const test = require('node:test');
const assert = require('node:assert/strict');

test('adding lead feedback or a follow-up updates the lead timestamp in the same transaction', async (t) => {
  const poolQueries = [];
  const clientQueries = [];
  const client = {
    query: async (sql, values) => {
      clientQueries.push({ sql, values });
      return { rows: [{ id: 1 }], rowCount: 1 };
    },
    release: () => {},
  };
  const dbPath = require.resolve('../src/config/db');
  const previousDb = require.cache[dbPath];
  require.cache[dbPath] = {
    id: dbPath,
    filename: dbPath,
    loaded: true,
    exports: {
      query: async (sql, values) => {
        poolQueries.push({ sql, values });
        return { rows: [] };
      },
      connect: async () => client,
    },
  };
  const modelPath = require.resolve('../src/models/lead.model');
  const previousModel = require.cache[modelPath];
  delete require.cache[modelPath];

  t.after(() => {
    delete require.cache[modelPath];
    if (previousModel) require.cache[modelPath] = previousModel;
    if (previousDb) require.cache[dbPath] = previousDb;
    else delete require.cache[dbPath];
  });

  const leadModel = require(modelPath);
  await leadModel.addNoteToLead(42, {
    remark: 'Client will revert',
    add_to_reminder: true,
    reminder_date: '2026-12-17',
    reminder_time: '10:30',
  }, 7);
  const noteQueries = [...clientQueries];
  const noteInsertIndex = noteQueries.findIndex(({ sql }) => sql.includes('INSERT INTO lead_notes'));
  const noteTouchIndex = noteQueries.findIndex(({ sql }) => sql.includes('UPDATE leads SET updated_at'));
  const noteCommitIndex = noteQueries.findIndex(({ sql }) => sql === 'COMMIT');
  assert.ok(noteInsertIndex >= 0);
  assert.ok(noteTouchIndex > noteInsertIndex);
  assert.ok(noteCommitIndex > noteTouchIndex);
  assert.deepEqual(noteQueries[noteTouchIndex].values, [42]);

  clientQueries.length = 0;
  await leadModel.addLeadFollowup(42, {
    remarks: 'Client will revert',
    followup_date: '2026-12-17',
    followup_time: '10:30',
  }, 7);
  const followupInsertIndex = clientQueries.findIndex(({ sql }) => sql.includes('INSERT INTO lead_followups'));
  const followupTouchIndex = clientQueries.findIndex(({ sql }) => sql.includes('UPDATE leads SET updated_at'));
  const followupCommitIndex = clientQueries.findIndex(({ sql }) => sql === 'COMMIT');
  assert.ok(followupInsertIndex >= 0);
  assert.ok(followupTouchIndex > followupInsertIndex);
  assert.ok(followupCommitIndex > followupTouchIndex);
  assert.deepEqual(clientQueries[followupTouchIndex].values, [42]);
  assert.ok(poolQueries.some(({ sql }) => sql.includes('CREATE TABLE IF NOT EXISTS lead_followups')));
});

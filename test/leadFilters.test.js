const test = require('node:test');
const assert = require('node:assert/strict');

const mockModule = (requestPath, exports) => {
  const filename = require.resolve(requestPath);
  const previous = require.cache[filename];
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
  return { filename, previous };
};

test('lead queries filter by assigned date and pending or completed follow-ups', async (t) => {
  const queries = [];
  const mockedModules = [
    mockModule('../src/config/db', {
      query: async (sql, values) => {
        queries.push({ sql, values });
        return { rows: [] };
      },
    }),
  ];
  const modelPath = require.resolve('../src/models/lead.model');
  const previousModel = require.cache[modelPath];
  delete require.cache[modelPath];

  t.after(() => {
    delete require.cache[modelPath];
    if (previousModel) require.cache[modelPath] = previousModel;
    for (const { filename, previous } of mockedModules) {
      if (previous) require.cache[filename] = previous;
      else delete require.cache[filename];
    }
  });

  const leadModel = require(modelPath);
  const sharedFilters = {
    dateField: 'assigned',
    dateFrom: '2026-12-01',
    dateTo: '2026-12-10',
    followupDate: '2026-12-09',
  };
  await leadModel.getAllLeads({
    role: 'chairman',
    userId: 1,
    filters: { ...sharedFilters, followup: 'pending' },
    includeHistory: true,
  });
  await leadModel.getAllLeads({
    role: 'chairman',
    userId: 1,
    filters: { ...sharedFilters, followup: 'completed' },
    includeHistory: true,
  });
  await leadModel.getAllLeads({
    role: 'chairman',
    userId: 1,
    filters: {
      dateField: 'updated',
      dateFrom: '2026-12-11',
      dateTo: '2026-12-16',
    },
  });

  const leadQueries = queries.filter(({ sql }) => sql.includes('SELECT l.*'));
  assert.equal(leadQueries.length, 3);
  assert.match(leadQueries[0].sql, /l\.assigned_at::date BETWEEN/);
  assert.match(leadQueries[0].sql, /fn\.done, false\) = false/);
  assert.match(leadQueries[0].sql, /fn\.followup_date = \$1::date/);
  assert.match(leadQueries[0].sql, /fn\.reminder_date = \$1::date/);
  assert.match(leadQueries[1].sql, /fn\.done = true/);
  assert.match(leadQueries[1].sql, /fn\.followup_date = \$1::date/);
  assert.doesNotMatch(leadQueries[1].sql, /NOT LIKE 'Superseded by follow-up scheduled for %'/);
  assert.match(leadQueries[0].sql, /AS latest_feedback/);
  assert.match(leadQueries[0].sql, /AS latest_activity_at/);
  assert.match(leadQueries[0].sql, /MAX\(n\.created_at\).*lead_notes/);
  assert.match(leadQueries[0].sql, /MAX\(f\.created_at\).*lead_followups/);
  assert.match(leadQueries[0].sql, /SELECT f\.remark, f\.created_at, f\.id, 1/);
  assert.doesNotMatch(leadQueries[0].sql, /'Follow-up ' \|\| to_char\(f\.followup_date/);
  assert.match(leadQueries[2].sql, /GREATEST\([\s\S]*MAX\(n\.created_at\)[\s\S]*MAX\(f\.created_at\)[\s\S]*\)::date BETWEEN/);
  assert.deepEqual(leadQueries[2].values, ['2026-12-11', '2026-12-16']);
});

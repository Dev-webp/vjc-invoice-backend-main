const pool = require('../config/db');

const itemRepository = {

  getAll: async ({ search, status, category, role, userId, page = 1, limit = 25 }) => {
    let baseQuery = ' FROM items WHERE 1=1';
    const values = [];
    let i = 1;

    if (search) {
      baseQuery += ` AND (service_name ILIKE $${i} OR category ILIKE $${i} OR country ILIKE $${i})`;
      values.push(`%${search}%`);
      i++;
    }
    if (status && status !== 'All') {
      baseQuery += ` AND status = $${i}`;
      values.push(status);
      i++;
    }
    if (category && category !== 'All') {
      baseQuery += ` AND category = $${i}`;
      values.push(category);
      i++;
    }

    const countResult = await pool.query(`SELECT COUNT(*)${baseQuery}`, values);
    const total = parseInt(countResult.rows[0].count, 10);

    const offset = (page - 1) * limit;
    const dataQuery = `SELECT *${baseQuery} ORDER BY created_at DESC LIMIT $${i} OFFSET $${i + 1}`;
    const result = await pool.query(dataQuery, [...values, limit, offset]);

    return { rows: result.rows, total };
  },

  getById: async (id) => {
    const result = await pool.query('SELECT * FROM items WHERE id = $1', [id]);
    return result.rows[0];
  },

  create: async (data) => {
    const {
      item_id, service_name, category, country,
      price, gst, duration, documents, description, status, created_by
    } = data;

    const result = await pool.query(
      `INSERT INTO items
        (item_id, service_name, category, country, price, gst,
         duration, documents, description, status, created_by,
         price_mode, gst_rate_bp, sac, effective_from, version, active,
         addon_insurance, addon_vendor_visa, addon_dummy_tickets)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,1,TRUE,$16,$17,$18)
       RETURNING *`,
      [item_id, service_name, category, country,
       price, gst, duration, documents, description, status, created_by || null,
       data.price_mode, data.gst_rate_bp, data.sac || null, data.effective_from || null,
       data.addon_insurance || 0, data.addon_vendor_visa || 0, data.addon_dummy_tickets || 0]
    );
    return result.rows[0];
  },

  // Edits the current item fields. Version bumps are handled by the service layer.
  update: async (id, data) => {
    const {
      service_name, category, country, price, gst,
      duration, documents, description, status
    } = data;

    const result = await pool.query(
      `UPDATE items SET
        service_name=$1, category=$2, country=$3, price=$4,
        gst=$5, duration=$6, documents=$7, description=$8,
        status=$9, price_mode=$11, gst_rate_bp=$12, sac=$13,
        effective_from=$14, version=$15, updated_at=NOW(),
        addon_insurance=$16, addon_vendor_visa=$17, addon_dummy_tickets=$18,
        active = ($9 = 'Active')
       WHERE id=$10 RETURNING *`,
      [service_name, category, country, price, gst,
       duration, documents, description, status, id,
       data.price_mode, data.gst_rate_bp, data.sac || null,
       data.effective_from || null, data.version,
       data.addon_insurance || 0, data.addon_vendor_visa || 0, data.addon_dummy_tickets || 0]
    );
    return result.rows[0];
  },

  // Deactivate instead of delete: referenced services must stay in the database.
  setActive: async (id, active) => {
    const result = await pool.query(
      `UPDATE items SET active = $2,
         status = CASE WHEN $2 THEN 'Active' ELSE 'Inactive' END,
         updated_at = NOW() WHERE id = $1 RETURNING *`,
      [id, active]
    );
    return result.rows[0];
  },

  insertVersion: async (itemId, v) => {
    await pool.query(
      `INSERT INTO item_versions
        (item_id, version, price, price_mode, gst_rate_bp, sac, effective_from, changed_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [itemId, v.version, v.price, v.price_mode, v.gst_rate_bp, v.sac || null,
       v.effective_from || null, v.changed_by || null]
    );
  },

  audit: async ({ entity, entityId, action, actorId, details }) => {
    await pool.query(
      `INSERT INTO audit_log (entity, entity_id, action, actor_id, details)
       VALUES ($1,$2,$3,$4,$5)`,
      [entity, entityId, action, actorId || null, details ? JSON.stringify(details) : null]
    );
  },

  getStats: async (role, userId) => {
    const whereClause = '';
    const itemResult = await pool.query(`
      SELECT
        COUNT(*) as total_items,
        COUNT(CASE WHEN status='Active' THEN 1 END) as active_items
      FROM items ${whereClause}
    `);
    const revenueResult = await pool.query(`
  SELECT COALESCE(SUM(total_amount), 0) AS total_revenue
  FROM invoices
  WHERE status = 'Approved'
`);
const mostSoldResult = await pool.query(`
  SELECT service_type
  FROM invoices
  WHERE status = 'Approved'
  GROUP BY service_type
  ORDER BY COUNT(*) DESC
  LIMIT 1
`);
    return {
  ...itemResult.rows[0],
  total_revenue: revenueResult.rows[0].total_revenue,
  most_sold: mostSoldResult.rows[0]?.service_type || "-",
};
  },
};

module.exports = itemRepository;
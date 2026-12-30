const itemService = require('../services/item.service');
const { priceCharge, toPaise, formatRupees } = require('../utils/pricing');

const itemController = {

  // GET /api/items/:id/price?discount_percent=10 or ?discount_amount=500
  // for the Convert-to-Sale / Discount screens. Fee, mode and GST rate always
  // come from the service master; the client never computes totals.
  getPrice: async (req, res) => {
    try {
      const item = await itemService.getItemById(req.params.id);
      if (!item || !item.active) {
        return res.status(404).json({ success: false, message: 'Service not found or inactive' });
      }
      if (item.gst_rate_bp === null || item.gst_rate_bp === undefined) {
        return res.status(400).json({ success: false, message: 'This service has no GST rate configured' });
      }
      const feePaise = toPaise(item.price);
      let pct = Number(req.query.discount_percent || 0);
      let discountPaise;
      if (req.query.discount_amount !== undefined) {
        const amount = Number(req.query.discount_amount);
        if (!Number.isFinite(amount) || amount < 0) {
          return res.status(400).json({ success: false, message: 'discount_amount must be zero or more' });
        }
        discountPaise = toPaise(amount);
        if (discountPaise > feePaise) {
          return res.status(400).json({ success: false, message: 'discount_amount cannot exceed the service fee' });
        }
        pct = feePaise > 0 ? (discountPaise * 10000 / feePaise) / 100 : 0;
      } else {
        if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
          return res.status(400).json({ success: false, message: 'discount_percent must be between 0 and 100' });
        }
        discountPaise = Math.round((feePaise * pct) / 100);
      }
      const priced = priceCharge({
        mode: item.price_mode,
        feePaise,
        discountPaise,
        rateBp: Number(item.gst_rate_bp),
      });
      res.json({
        success: true,
        item: {
          id: item.id,
          service_name: item.service_name,
          price_mode: item.price_mode,
          gst_rate_bp: item.gst_rate_bp,
          version: item.version,
        },
        fee: formatRupees(feePaise),
        discount_percent: pct,
        discount: formatRupees(discountPaise),
        base: formatRupees(priced.base),
        gst: formatRupees(priced.gst),
        payable: formatRupees(priced.payable),
        // paise values for callers that need exact math
        base_paise: priced.base,
        gst_paise: priced.gst,
        payable_paise: priced.payable,
        fee_paise: feePaise,
        discount_paise: discountPaise,
      });
    } catch (err) {
      res.status(400).json({ success: false, message: err.message });
    }
  },


  getAll: async (req, res) => {
    try {
      const { search, status, category, page, limit } = req.query;
      const role   = req.user?.role;
      const userId = req.user?.id;
      const data = await itemService.getAllItems({ search, status, category, role, userId, page, limit });
      res.json({ success: true, ...data });
    } catch (err) {
      res.status(500).json({ success: false, message: err.message });
    }
  },
  getById: async (req, res) => {
    try {
      const item = await itemService.getItemById(req.params.id);
      res.json({ success: true, item });
    } catch (err) {
      res.status(404).json({ success: false, message: err.message });
    }
  },
create: async (req, res) => {
    try {
      const itemData = req.user?.role === 'chairman'
        ? req.body
        : { ...req.body, status: 'Active', agreement_service_key: null };
      const item = await itemService.createItem(itemData, req.user?.id);
      res.json({ success: true, item });  // ✅ ఈ line missing ఉంది!
    } catch (err) {
      res.status(400).json({ success: false, message: err.message });
    }
  },
  update: async (req, res) => {
    try {
      const itemData = { ...req.body };
      if (req.user?.role !== 'chairman') delete itemData.agreement_service_key;
      const item = await itemService.updateItem(req.params.id, itemData, req.user?.id);
      res.json({ success: true, item });
    } catch (err) {
      res.status(400).json({ success: false, message: err.message });
    }
  },

  // "Delete" now deactivates the service; nothing is removed from the database.
  delete: async (req, res) => {
    try {
      await itemService.deactivateItem(req.params.id, req.user?.id);
      res.json({ success: true, message: 'Service deactivated' });
    } catch (err) {
      res.status(400).json({ success: false, message: err.message });
    }
  },
};

module.exports = itemController;
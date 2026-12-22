const itemRepository = require('../repositories/item.repository');
const { generateItemId } = require('../models/item');
const { validateItemInput } = require('../utils/itemValidation');

// Fields whose change creates a new pricing version (spec: new price applies to new quotes only).
const PRICING_FIELDS = ['price', 'price_mode', 'gst_rate_bp', 'sac'];

const sameValue = (a, b) => {
  if (a === null || a === undefined || a === '') return b === null || b === undefined || b === '';
  if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b);
  return String(a) === String(b);
};

const itemService = {

  getAllItems: async (filters) => {
    const { rows: items, total } = await itemRepository.getAll(filters);
    const addonMap = await itemRepository.getAddonsForItems(items.map((i) => i.id));
    items.forEach((i) => { i.addons = addonMap[i.id] || []; });
    const stats = await itemRepository.getStats(filters.role, filters.userId);
    const page  = Number(filters.page)  || 1;
    const limit = Number(filters.limit) || 25;
    const totalPages = Math.ceil(total / limit);
    return { items, stats, total, page, totalPages };
  },

  getItemById: async (id) => {
    const item = await itemRepository.getById(id);
    if (!item) throw new Error('Item not found');
    item.addons = (await itemRepository.getAddonsForItems([item.id]))[item.id] || [];
    return item;
  },

  createItem: async (data, actorId) => {
    const normalized = {
      ...data,
      price_mode: data.price_mode || 'exclusive',
      gst_rate_bp: data.gst_rate_bp ?? (data.gst === undefined || data.gst === null
        ? null
        : Math.round(Number(data.gst) * 100)),
    };
    const errors = validateItemInput(normalized);
    if (errors.length) throw new Error(errors.join('; '));

    const item_id = await generateItemId();
    const item = await itemRepository.create({ ...normalized, item_id, created_by: actorId });
    if (Array.isArray(data.addons)) await itemRepository.saveAddons(item.id, data.addons);
    item.addons = (await itemRepository.getAddonsForItems([item.id]))[item.id] || [];

    await itemRepository.insertVersion(item.id, {
      version: 1,
      price: normalized.price,
      price_mode: normalized.price_mode,
      gst_rate_bp: normalized.gst_rate_bp,
      sac: normalized.sac,
      effective_from: normalized.effective_from,
      changed_by: actorId,
    });
    await itemRepository.audit({
      entity: 'item', entityId: item.id, action: 'create', actorId,
      details: { item_id, price: normalized.price, price_mode: normalized.price_mode, gst_rate_bp: normalized.gst_rate_bp },
    });
    return item;
  },

  updateItem: async (id, data, actorId) => {
    const existing = await itemRepository.getById(id);
    if (!existing) throw new Error('Item not found');

    const merged = { ...existing, ...data };
    const errors = validateItemInput(merged);
    if (errors.length) throw new Error(errors.join('; '));

    const changedPricing = PRICING_FIELDS.filter((f) => !sameValue(existing[f], merged[f]));
    const version = existing.version + (changedPricing.length ? 1 : 0);

    const item = await itemRepository.update(id, { ...merged, version });
    if (Array.isArray(data.addons)) await itemRepository.saveAddons(id, data.addons);
    item.addons = (await itemRepository.getAddonsForItems([id]))[id] || [];

    if (changedPricing.length) {
      await itemRepository.insertVersion(id, {
        version,
        price: merged.price,
        price_mode: merged.price_mode,
        gst_rate_bp: merged.gst_rate_bp,
        sac: merged.sac,
        effective_from: merged.effective_from,
        changed_by: actorId,
      });
    }

    await itemRepository.audit({
      entity: 'item', entityId: id, action: 'update', actorId,
      details: { changed_pricing_fields: changedPricing, version },
    });
    return item;
  },

  // Replaces the old hard delete. A referenced service is deactivated, never removed.
  deactivateItem: async (id, actorId) => {
    const existing = await itemRepository.getById(id);
    if (!existing) throw new Error('Item not found');

    const item = await itemRepository.setActive(id, false);
    await itemRepository.audit({
      entity: 'item', entityId: id, action: 'deactivate', actorId,
      details: { item_id: existing.item_id },
    });
    return item;
  },
};

module.exports = itemService;

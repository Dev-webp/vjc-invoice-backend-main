const itemId = (value) => {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

const itemIds = (items = []) => [...new Set(
  items.map((item) => itemId(item?.item_id)).filter((id) => id !== null),
)];

const templateKeysByItemId = (rows = []) => new Map(
  rows
    .map((row) => [itemId(row.id), String(row.agreement_service_key || '').trim() || null])
    .filter(([id]) => id !== null),
);

const snapshot = (items, rows) => {
  const templateKeys = templateKeysByItemId(rows);
  return items.map((item) => {
    if (!item || typeof item !== 'object' || item.item_id == null) return item;
    return {
      ...item,
      agreement_service_key: templateKeys.get(itemId(item.item_id)) || null,
    };
  });
};

const hydrateLegacy = (items, rows) => {
  const templateKeys = templateKeysByItemId(rows);
  return items.map((item) => {
    if (!item || typeof item !== 'object' || item.item_id == null
      || String(item.agreement_service_key || '').trim()) return item;
    return {
      ...item,
      agreement_service_key: templateKeys.get(itemId(item.item_id)) || null,
    };
  });
};

module.exports = { itemIds, snapshot, hydrateLegacy };

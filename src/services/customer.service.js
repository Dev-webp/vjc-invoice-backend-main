const customerRepository = require('../repositories/customer.repository');
const { generateCustomerId } = require('../models/customer');

const customerService = {

  getAllCustomers: async (filters) => {
    const { rows: customers, total } = await customerRepository.getAll(filters);
    const stats = await customerRepository.getStats(filters.role, filters.userId);
if (filters.role !== "chairman") {
  customers.forEach((customer, index) => {
    customer.display_customer_id =
      "CUS" + String(index + 1).padStart(3, "0");
  });
}

const page  = Number(filters.page)  || 1;
const limit = Number(filters.limit) || 25;
const totalPages = Math.ceil(total / limit);

return { customers, stats, total, page, totalPages };
  },

  getCustomerById: async (id) => {
    const customer = await customerRepository.getById(id);
    if (!customer) throw new Error('Customer not found');
    return customer;
  },

  createCustomer: async (data) => {
  // Check duplicate email
  const { rows: existing } = await customerRepository.getAll({
    search: data.email,
    role: 'chairman', // always check all customers for duplicate email
    userId: null,
  });

  const emailExists = existing.find(
    c => c.email?.toLowerCase() === data.email?.toLowerCase()
  );

  if (emailExists) throw new Error('Email already exists');

  // Retry only collisions on the generated ID; other database errors must surface.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const customer_id = await generateCustomerId();
    try {
      return await customerRepository.create({ ...data, customer_id });
    } catch (err) {
      if (err.code !== '23505' || err.constraint !== 'customers_customer_id_key' || attempt === 2) {
        throw err;
      }
    }
  }
},

  updateCustomer: async (id, data, actor = {}) => {
    const customer = await customerRepository.getById(id);
    if (!customer) throw new Error('Customer not found');
    const oldEmail = String(customer.email || '').trim();
    const newEmail = String(data.email === undefined ? oldEmail : data.email || '').trim();
    const oldPhone = String(customer.phone || '').trim();
    const newPhone = String(data.phone === undefined ? oldPhone : data.phone || '').trim();
    const emailChanged = oldEmail.toLowerCase() !== newEmail.toLowerCase();
    const phoneChanged = oldPhone !== newPhone;
    let contactAudit = null;

    if (emailChanged || phoneChanged) {
      const role = String(actor.role || '').toLowerCase();
      if (!['chairman', 'mis-executive'].includes(role)) {
        const error = new Error('Only MIS or Chairman can change a registered email or mobile number');
        error.status = 403;
        throw error;
      }
      if (emailChanged && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail)) {
        const error = new Error('Enter a valid registered email address');
        error.status = 400;
        throw error;
      }
      const reason = String(data.contact_change_reason || '').trim();
      if (reason.length < 5) {
        const error = new Error('Provide a reason of at least 5 characters for changing the registered contact details');
        error.status = 400;
        throw error;
      }
      contactAudit = {
        userId: actor.userId || null,
        role,
        reason,
        oldEmail,
        newEmail,
        oldPhone,
        newPhone,
      };
    }

    return customerRepository.update(id, { ...customer, ...data, email: newEmail, phone: newPhone }, contactAudit);
  },

  deleteCustomer: async (id) => {
    const customer = await customerRepository.getById(id);
    if (!customer) throw new Error('Customer not found');
    return await customerRepository.delete(id);
  }
};

module.exports = customerService;
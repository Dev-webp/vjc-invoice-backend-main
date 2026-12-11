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

  updateCustomer: async (id, data) => {
    const customer = await customerRepository.getById(id);
    if (!customer) throw new Error('Customer not found');
    return await customerRepository.update(id, data);
  },

  deleteCustomer: async (id) => {
    const customer = await customerRepository.getById(id);
    if (!customer) throw new Error('Customer not found');
    return await customerRepository.delete(id);
  }
};

module.exports = customerService;
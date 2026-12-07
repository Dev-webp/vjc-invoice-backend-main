// "Customer first" rule: a discount or an invoice needs a saved customer,
// and when it comes from a lead, that customer must belong to that lead.
// Pure function: the caller loads the customer row.

const customerGateErrors = ({ customer, leadId }) => {
  if (!customer) return ['Add the customer first, then create the discount or invoice'];
  if (leadId !== undefined && leadId !== null && Number(customer.lead_id) !== Number(leadId)) {
    return ['This customer is not linked to this lead'];
  }
  return [];
};

module.exports = { customerGateErrors };

const discountService = require('../services/discount.service');

const fail = (res, err) => res.status(400).json({ success: false, message: err.message });

const discountController = {

  create: async (req, res) => {
    try {
      const { request, preview } = await discountService.createRequest(req.body, req.user);
      res.status(201).json({ success: true, request, preview });
    } catch (err) { fail(res, err); }
  },

  list: async (req, res) => {
    try {
      const requests = await discountService.listRequests(req.user);
      res.json({ success: true, requests });
    } catch (err) { fail(res, err); }
  },

  details: async (req, res) => {
    try {
      const request = await discountService.getRequestDetails(req.params.id, req.user);
      res.json({ success: true, request });
    } catch (err) { fail(res, err); }
  },

  approve: async (req, res) => {
    try {
      const request = await discountService.approveRequest(req.params.id, req.body, req.user);
      res.json({ success: true, request });
    } catch (err) { fail(res, err); }
  },

  reject: async (req, res) => {
    try {
      const request = await discountService.rejectRequest(req.params.id, req.body, req.user);
      res.json({ success: true, request });
    } catch (err) { fail(res, err); }
  },

  emailActionDetails: async (req, res) => {
    try {
      const request = await discountService.getEmailActionRequest(req.params.token);
      res.set('Cache-Control', 'no-store');
      res.json({ success: true, request });
    } catch (err) { fail(res, err); }
  },

  emailAction: async (req, res) => {
    try {
      const request = await discountService.decideByEmailToken(req.params.token, req.body);
      res.set('Cache-Control', 'no-store');
      res.json({ success: true, request });
    } catch (err) { fail(res, err); }
  },

  createInvoice: async (req, res) => {
    try {
      const invoice = await discountService.createInvoiceForApprovedRequest(req.params.id, req.user);
      res.status(201).json({ success: true, invoice });
    } catch (err) { fail(res, err); }
  },

  maintenance: async (req, res) => {
    try {
      const result = await discountService.runMaintenance();
      res.json({ success: true, ...result });
    } catch (err) { fail(res, err); }
  },

  resendMissingApprovalLinks: async (req, res) => {
    try {
      const resent = await discountService.resendMissingApprovalLinks();
      res.json({ success: true, resent });
    } catch (err) { fail(res, err); }
  },
};

module.exports = discountController;

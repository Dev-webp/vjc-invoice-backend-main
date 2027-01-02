// Who may do what to an agreement, and when. Kept free of the database so it can be tested.
const STATUS = Object.freeze({ DRAFT: 'Draft', GENERATED: 'Generated', SIGNED: 'Signed', CANCELLED: 'Cancelled' });

const canEdit = (agreement) => !!agreement && agreement.status === STATUS.DRAFT;
const canGenerate = (agreement) => !!agreement && agreement.status === STATUS.DRAFT;
const canUploadSigned = (agreement) => !!agreement && agreement.status === STATUS.GENERATED;
const canUploadSignedFile = (agreement) =>
  !!agreement && [STATUS.GENERATED, STATUS.SIGNED].includes(agreement.status);
const canCancel = (agreement, role) =>
  !!agreement && String(role || '').toLowerCase() === 'chairman'
  && [STATUS.GENERATED, STATUS.SIGNED].includes(agreement.status);
const canDownload = (agreement) => !!agreement && agreement.status !== STATUS.DRAFT;

const SIGN_METHODS = ['Physical', 'Uploaded'];
const MAX_SIGNED_FILE_BYTES = 15 * 1024 * 1024;
const SIGNED_MIME_TYPES = ['application/pdf', 'image/jpeg', 'image/png'];

// A case officer can be assigned only when a Signed agreement exists for the service.
const agreementAllowsCaseOfficer = (agreements, serviceKey) =>
  (agreements || []).some((a) => a.service_key === serviceKey && a.status === STATUS.SIGNED);

const validateSignedUpload = ({ method, mime, size }) => {
  if (!SIGN_METHODS.includes(method)) return 'Choose how it was signed: Physical or Uploaded';
  if (!SIGNED_MIME_TYPES.includes(mime)) return 'The signed copy must be a PDF, JPG or PNG';
  if (!size || size <= 0) return 'The signed file is empty';
  if (size > MAX_SIGNED_FILE_BYTES) return 'The signed file is larger than 15 MB';
  return null;
};

module.exports = {
  STATUS, SIGN_METHODS, MAX_SIGNED_FILE_BYTES, SIGNED_MIME_TYPES,
  canEdit, canGenerate, canUploadSigned, canUploadSignedFile, canCancel, canDownload,
  agreementAllowsCaseOfficer, validateSignedUpload,
};

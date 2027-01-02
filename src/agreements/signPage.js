// Public agreement signing page — no login. Opened via the per-agreement sign_token link.
// Shows the generated agreement (or an uploaded paper scan). The client draws or types a
// signature; the page stamps it into the footer on every page and submits the signed PDF.

const esc = (v) => String(v === undefined || v === null ? '' : v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const page = ({
  token, agreementNo, serviceName, clientName, status, hasScan, zones,
  maskedEmail = 'your registered email',
  consentText = 'I have reviewed this agreement and consent to sign it electronically.',
}) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign Agreement ${esc(agreementNo)}</title>
<script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js"></script>
<script src="https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js"></script>
<style>
  *{box-sizing:border-box} body{margin:0;font-family:Arial,Helvetica,sans-serif;background:#f2f5f7;color:#1c2b36}
  .wrap{max-width:980px;margin:0 auto;padding:24px}
  .topbar{display:flex;align-items:center;justify-content:space-between;margin:0 0 18px;padding:0 2px}
  .brand{font-size:15px;font-weight:800;letter-spacing:.09em;color:#173b55}
  .brand span{display:block;margin-top:3px;font-size:10px;font-weight:500;letter-spacing:.13em;color:#71808d}
  .secure{font-size:12px;color:#627383}
  .card{background:#fff;border:1px solid #dfe6eb;border-radius:14px;padding:22px;margin-bottom:16px;box-shadow:0 5px 18px rgba(27,52,70,.055)}
  .signHeader{border-top:4px solid #197b8e}
  h1{font-size:22px;line-height:1.25;margin:0 0 8px;color:#173b55}
  .sub{color:#687987;font-size:14px;line-height:1.5;margin-bottom:2px}
  .badge{display:inline-block;padding:5px 11px;border-radius:20px;font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;background:#fff4df;color:#98630c}
  #doc{width:100%;background:#eef2f4;border-radius:8px;padding:12px}
  #doc canvas{display:block;width:100%;height:auto;margin:0 auto 12px;border:1px solid #d8e0e5;box-shadow:0 2px 9px rgba(15,35,50,.12);background:#fff}
  #doc img{display:block;width:100%;height:auto;margin:0 auto 12px;border:1px solid #d8e0e5;box-shadow:0 2px 9px rgba(15,35,50,.12);background:#fff}
  .sigwrap{border:1px solid #b9c9d2;border-radius:9px;background:#fbfcfd;padding:8px;margin-top:8px}
  canvas#sig{width:100%;height:170px;touch-action:none;cursor:crosshair;display:block}
  input[type=text]{width:100%;padding:12px;border:1px solid #cbd6dd;border-radius:8px;margin-top:8px;font-size:15px;color:#1c2b36}
  input[type=text]:focus{outline:2px solid rgba(25,123,142,.2);border-color:#197b8e}
  button.go{width:100%;padding:14px;margin-top:14px;border:0;border-radius:8px;background:#176d7d;color:#fff;font-size:15px;font-weight:700;cursor:pointer}
  button.go:hover{background:#125968}
  button.go:disabled{background:#aab7bf;cursor:default}
  .small{font-size:12px;color:#71808d;margin-top:8px;text-align:center;line-height:1.5}
  #msg{margin-top:10px;font-size:14px;font-weight:600;display:none}
  .done{text-align:center;padding:34px 20px}
  .done h2{color:#246743}
  .wait{text-align:center;padding:48px 20px;color:#586b79}
  .dl{display:inline-block;margin-top:12px;padding:10px 17px;border:1px solid #197b8e;border-radius:8px;background:#fff;color:#176d7d;text-decoration:none;font:700 13px Arial,Helvetica,sans-serif;cursor:pointer}
  .dl:hover{background:#176d7d;color:#fff}
  @media(max-width:640px){.wrap{padding:14px}.card{padding:16px;border-radius:11px}h1{font-size:19px}.secure{font-size:11px}#doc{padding:6px}}
</style></head><body>
<div class="wrap">
  <div class="topbar"><div class="brand">VJC OVERSEAS<span>DIGITAL AGREEMENTS</span></div><div class="secure">Secure agreement portal</div></div>
  <div class="card signHeader">
    <h1>Service Agreement</h1>
    <div class="sub">${esc(serviceName)} · Client: ${esc(clientName)} · <span class="badge">${esc(status)}</span></div>
    ${status === 'Generated' && hasScan ? `<button class="dl" type="button" onclick="downloadAgreement()">Download agreement</button>` : ''}
  </div>

  ${status === 'Signed' ? `
  <div class="card done">
    <h2>Agreement signed and locked</h2>
    <p>A signed PDF copy has been emailed to the registered customer.</p>
    <a class="dl" href="${token}/signed-file" download>Download signed agreement</a>
  </div>` : `
  ${!hasScan ? `
  <div class="card wait"><h2>Being prepared</h2><p>The agreement scan is being uploaded. Please try this link again later.</p></div>` : `
  <div class="card" id="verifyCard">
    <h2>Email verification required</h2>
    <p class="sub">A one-time code will be sent to ${esc(maskedEmail)}. You must verify this email before viewing or signing the agreement.</p>
    <button class="go" id="sendOtpBtn" type="button" onclick="requestOtp()">Send verification code</button>
    <div id="otpEntry" style="display:none;margin-top:14px">
      <label for="otpCode" style="font-size:14px;font-weight:600">Six-digit verification code</label>
      <input type="text" id="otpCode" inputmode="numeric" autocomplete="one-time-code" maxlength="12" placeholder="Enter code" oninput="handleOtpInput(this)">
      <button class="go" id="verifyOtpBtn" type="button" onclick="verifyOtp()">Verify email</button>
    </div>
    <div id="otpMsg" role="status" aria-live="polite"></div>
    <div class="small">The code expires after 10 minutes. VJC staff will never ask you to share it.</div>
  </div>

  <div id="signingContent" style="display:none">
  <div class="card"><div id="doc"><p class="small">Loading agreement…</p></div></div>

  <div class="card" id="formCard">
    <label for="signerName" style="font-size:14px;font-weight:600">Your full name (as signed)</label>
    <input type="text" id="signerName" maxlength="120" placeholder="Full name">
    <div role="group" aria-labelledby="signatureLabel" style="margin-top:12px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
        <span id="signatureLabel" style="font-size:14px;font-weight:600">Signature — draw below or type your name</span>
        <button type="button" onclick="clearCanvas()" style="border:1px solid #ccc;background:#fff;border-radius:6px;padding:4px 10px;cursor:pointer">Clear</button>
      </div>
      <div class="sigwrap"><canvas id="sig" role="img" aria-label="Signature drawing area; typing your name below is also available"></canvas></div>
      <label for="typeName" style="font-size:14px;font-weight:600">Or type your name to render the signature</label>
      <input type="text" id="typeName" maxlength="80" placeholder="Type name here" oninput="renderTyped()">
    </div>
    <p class="small" style="text-align:left">Your signature will be placed in the signature area at the bottom of every page.</p>
    <label style="display:flex;align-items:flex-start;gap:8px;margin-top:12px;font-size:13px;line-height:1.45">
      <input type="checkbox" id="consent" style="margin-top:2px;flex:0 0 auto">
      <span>${esc(consentText)}</span>
    </label>
    <button class="go" id="btnSign" onclick="submitSign()">Submit signature</button>
    <div id="msg"></div>
    <div style="margin-top:18px;padding-top:16px;border-top:1px solid #e5eaee">
      <label for="signedFile" style="font-size:14px;font-weight:600">Already signed a paper copy?</label>
      <input type="file" id="signedFile" accept="application/pdf" style="display:block;margin-top:10px">
      <button class="go" id="btnUpload" type="button" onclick="submitUpload()">Upload signed PDF</button>
    </div>
    <div class="small">This link is unique to this agreement. Once signed, the agreement cannot be changed.</div>
  </div>

  <div class="card done" id="doneCard" style="display:none">
    <h2>Thank you — agreement signed</h2>
    <p id="doneText">The signed PDF copy has been emailed to the registered customer.</p>
    <button class="dl" type="button" onclick="downloadSignedAgreement()">Download signed agreement</button>
  </div>`}
  </div>
  `}
</div>
<script>
const TOKEN = ${JSON.stringify(token)};
const SCAN_MIME = ${JSON.stringify(hasScan ? 'scan' : '')};
const BASE = location.pathname.replace(/\\/$/, '');
// Signature zones measured when the agreement PDF was generated: fractions of each page
// where the document reserves space for a signature. kind 'client' is stamped on signing;
// kind 'consultant' already holds the consultant's uploaded signature in the PDF.
const ZONES = ${JSON.stringify(Array.isArray(zones) ? zones : [])};
const CONSENT_TEXT = ${JSON.stringify(consentText)};
const pageCanvases = [];
let OTP_SESSION = '';

// ---------- signature pad ----------
const cv = document.getElementById('sig');
let ctx = null, drawing = false, hasInk = false, typed = false;
function initPad(){
  if (!cv) return;
  const r = cv.getBoundingClientRect();
  cv.width = r.width * devicePixelRatio; cv.height = r.height * devicePixelRatio;
  ctx = cv.getContext('2d'); ctx.scale(devicePixelRatio, devicePixelRatio);
  ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.strokeStyle = '#1a1a2e';
  if (typed) renderTyped();
}
function pos(e){ const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
cv && cv.addEventListener('pointerdown', (e) => { drawing = true; typed = false; const [x,y]=pos(e); ctx.beginPath(); ctx.moveTo(x,y); cv.setPointerCapture(e.pointerId); });
cv && cv.addEventListener('pointermove', (e) => { if (!drawing) return; const [x,y]=pos(e); ctx.lineTo(x,y); ctx.stroke(); hasInk = true; });
cv && cv.addEventListener('pointerup', () => drawing = false);
function clearCanvas(){ if(!ctx) return; ctx.clearRect(0,0,cv.width,cv.height); hasInk = false; typed = false; document.getElementById('typeName').value=''; }
function renderTyped(){
  if (!ctx) return;
  const t = document.getElementById('typeName').value.trim();
  ctx.clearRect(0,0,cv.width,cv.height); hasInk = false; typed = !!t;
  if (!t) return;
  ctx.font = '44px "Segoe Script","Brush Script MT","Lucida Handwriting",cursive';
  ctx.fillStyle = '#1a1a2e'; ctx.textBaseline = 'middle';
  ctx.fillText(t, 16, cv.getBoundingClientRect().height/2);
  hasInk = true;
}

// ---------- load the scan ----------
function otpMsg(text, success){
  const node = document.getElementById('otpMsg');
  node.style.display = 'block';
  node.style.color = success ? '#1b6e35' : '#c62828';
  node.textContent = text;
}
function handleOtpInput(input){
  input.value = input.value.replace(/\\D/g, '').slice(0, 6);
  const node = document.getElementById('otpMsg');
  if (node.textContent.startsWith('Enter ')) {
    node.style.display = 'none';
    node.textContent = '';
  }
}
async function requestOtp(){
  const btn = document.getElementById('sendOtpBtn');
  btn.disabled = true;
  try {
    const r = await fetch(BASE + '/otp/request', { method: 'POST' });
    const d = await r.json();
    if (!r.ok || !d.success) {
      const error = new Error(d.message || 'Could not send the verification code');
      error.status = r.status;
      throw error;
    }
    document.getElementById('otpEntry').style.display = 'block';
    otpMsg('A verification code was sent to ' + d.email + '.', true);
    document.getElementById('otpCode').focus();
  } catch(e) {
    if (e.status === 429) {
      document.getElementById('otpEntry').style.display = 'block';
      document.getElementById('otpCode').focus();
      otpMsg(e.message + '. If you received a code recently, enter the latest one below.', false);
    } else {
      otpMsg(e.message, false);
    }
    btn.disabled = false;
  }
}
async function verifyOtp(){
  const btn = document.getElementById('verifyOtpBtn');
  const otp = document.getElementById('otpCode').value.trim();
  if (!/^[0-9]{6}$/.test(otp)) return otpMsg('Enter exactly six digits using numbers only.', false);
  btn.disabled = true;
  otpMsg('Checking verification code...', true);
  try {
    const r = await fetch(BASE + '/otp/verify', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({ otp })
    });
    const d = await r.json();
    if (!r.ok || !d.success) throw new Error(d.message || 'Email verification failed');
    OTP_SESSION = d.session_token;
    document.getElementById('verifyCard').style.display = 'none';
    document.getElementById('signingContent').style.display = 'block';
    await loadScan();
  } catch(e) {
    otpMsg(e.message, false);
    btn.disabled = false;
  }
}
async function downloadAgreement(){
  try {
    const r = await fetch(BASE + '/scan', { headers: {Authorization: 'Bearer ' + OTP_SESSION} });
    if (!r.ok) throw new Error('Could not download the agreement');
    const blob = await r.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const ext = blob.type === 'application/pdf' ? '.pdf' : blob.type === 'image/png' ? '.png' : '.jpg';
    link.href = url; link.download = ${JSON.stringify(`${agreementNo}`)} + ext;
    document.body.appendChild(link); link.click(); link.remove();
    URL.revokeObjectURL(url);
  } catch(e) { otpMsg(e.message, false); }
}
async function downloadSignedAgreement(){
  try {
    const r = await fetch(BASE + '/signed-file', { headers: {Authorization: 'Bearer ' + OTP_SESSION} });
    if (!r.ok) throw new Error('Could not download the signed agreement');
    const blob = await r.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = ${JSON.stringify(`${agreementNo}-signed.pdf`)};
    document.body.appendChild(link); link.click(); link.remove();
    URL.revokeObjectURL(url);
  } catch(e) { otpMsg(e.message, false); }
}
async function loadScan(){
  const doc = document.getElementById('doc');
  if (!doc) return;
  try {
    const r = await fetch(BASE + '/scan', { headers: {Authorization: 'Bearer ' + OTP_SESSION} });
    if (!r.ok) throw new Error('Could not load the agreement');
    const blob = await r.blob();
    if (blob.type === 'application/pdf') await renderPdf(blob, doc);
    else await renderImage(blob, doc);
  } catch(e){ doc.innerHTML = '<p class="small" style="color:#c62828">' + e.message + '</p>'; }
}
function renderImage(blob, doc){
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      pageCanvases.push({ canvas: c, mime: blob.type });
      doc.innerHTML = ''; doc.appendChild(c);
      addSignatureGuide();
      initPad(); res();
    };
    img.onerror = rej; img.src = URL.createObjectURL(blob);
  });
}
async function renderPdf(blob, doc){
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  const data = await blob.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data }).promise;
  doc.innerHTML = '';
  for (let p = 1; p <= pdf.numPages; p++){
    const page = await pdf.getPage(p);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(2, 1600 / Math.max(base.width, base.height));
    const vp = page.getViewport({ scale });
    const c = document.createElement('canvas');
    c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    pageCanvases.push({ canvas: c, mime: 'image/jpeg' });
    doc.appendChild(c);
  }
  addSignatureGuide();
  initPad();
}

// ---------- composite + submit ----------
// Client signature zones: measured positions stored with the agreement. Agreements generated
// before zone measurement fall back to the repeated footer signature box on every page.
function clientZones(){
  const measured = ZONES.filter((z) => z && z.kind === 'client' && Number.isFinite(z.page));
  if (measured.length) return measured;
  return pageCanvases.map((_, i) => ({ page: i, x: 0.10, y: 0.872, w: 0.27, h: 0.037 }));
}
function wrapFor(pc){
  if (pc.wrap) return pc.wrap;
  const wrap = document.createElement('div');
  wrap.style.position = 'relative';
  pc.canvas.parentNode.insertBefore(wrap, pc.canvas);
  wrap.appendChild(pc.canvas);
  pc.wrap = wrap;
  return wrap;
}
function addSignatureGuide(){
  clientZones().forEach((z) => {
    const pc = pageCanvases[z.page];
    if (!pc) return;
    const box = document.createElement('div');
    box.className = 'sigguide';
    box.style.cssText = 'position:absolute;left:' + (z.x * 100) + '%;top:' + (z.y * 100) + '%;width:' + (z.w * 100) + '%;height:' + (z.h * 100) + '%;border:2px dashed #e65100;background:rgba(230,81,0,0.06);pointer-events:none';
    box.innerHTML = '<span style="position:absolute;top:2px;left:6px;font-size:12px;color:#e65100;font-weight:700">Signature here</span>';
    wrapFor(pc).appendChild(box);
  });
}
function stampZone(pc, z){
  const c = pc.canvas;
  const lc = c.getContext('2d');
  const zx = z.x * c.width, zy = z.y * c.height, zw = z.w * c.width, zh = z.h * c.height;
  const s = Math.min(zw / cv.width, zh / cv.height);
  const w = cv.width * s, h = cv.height * s;
  lc.drawImage(cv, zx + (zw - w) / 2, zy + (zh - h) / 2, w, h);
}
async function submitSign(){
  const name = document.getElementById('signerName').value.trim();
  if (name.length < 2) return msg('Enter your full name', false);
  if (!document.getElementById('consent').checked) return msg('Confirm your consent before signing', false);
  if (!hasInk) return msg('Please draw or type your signature first', false);
  if (!pageCanvases.length) return msg('The agreement is still loading, try again', false);
  const btn = document.getElementById('btnSign'); btn.disabled = true;
  try {
    // stamp the signature into every reserved client signature area
    for (const z of clientZones()){
      const pc = pageCanvases[z.page];
      if (pc) stampZone(pc, z);
    }

    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF({ unit: 'pt', format: 'a4' });
    const PW = 595.28, PH = 841.89;
    for (let i = 0; i < pageCanvases.length; i++){
      if (i > 0) pdf.addPage();
      const c = pageCanvases[i].canvas;
      const data = c.toDataURL('image/jpeg', 0.92);
      const s = Math.min(PW / c.width, PH / c.height);
      const w = c.width * s, h = c.height * s;
      pdf.addImage(data, 'JPEG', (PW - w) / 2, (PH - h) / 2, w, h);
    }
    const signedPdf = pdf.output('datauristring');
    const r = await fetch(BASE + '/sign', { method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({
        signed_pdf: signedPdf, signer_name: name, signature: cv.toDataURL('image/png'),
        otp_session: OTP_SESSION, consent: true, consent_text: CONSENT_TEXT
      }) });
    const d = await r.json();
    if (!r.ok || !d.success) throw new Error(d.message || 'Could not save signature');
    completeSigning(name);
  } catch(e){ msg(e.message, false); btn.disabled = false; }
}
async function submitUpload(){
  const name = document.getElementById('signerName').value.trim();
  const file = document.getElementById('signedFile').files[0];
  if (name.length < 2) return msg('Enter your full name', false);
  if (!file) return msg('Choose the signed PDF first', false);
  if (!document.getElementById('consent').checked) return msg('Confirm your consent before signing', false);
  const btn = document.getElementById('btnUpload'); btn.disabled = true;
  try {
    const form = new FormData();
    form.append('file', file);
    form.append('signer_name', name);
    form.append('otp_session', OTP_SESSION);
    form.append('consent', 'true');
    form.append('consent_text', CONSENT_TEXT);
    const r = await fetch(BASE + '/upload', { method: 'POST', body: form });
    const d = await r.json();
    if (!r.ok || !d.success) throw new Error(d.message || 'Could not upload the signed agreement');
    completeSigning(name);
  } catch(e){ msg(e.message, false); btn.disabled = false; }
}
function completeSigning(name){
  document.querySelectorAll('#doc [data-sigguide], #doc .sigguide').forEach((n) => n.remove());
  const docCard = document.getElementById('doc')?.closest('.card');
  if (docCard) docCard.style.display = 'none';
  document.getElementById('formCard').style.display='none';
  document.getElementById('doneCard').style.display='block';
  document.getElementById('doneText').textContent = 'Signed as ' + name + '. The signed PDF copy has been emailed to the registered customer, and this agreement is now locked.';
}
function msg(t, ok){ const m = document.getElementById('msg'); if(!m) return; m.style.display='block'; m.style.color = ok ? '#1b6e35' : '#c62828'; m.textContent = t; }

</script></body></html>`;

// Shown when the consultant has not uploaded the bond-paper scan yet.
const waitPage = ({ token, agreementNo, serviceName, clientName }) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agreement ${esc(agreementNo)}</title>
<style>body{font-family:Arial,sans-serif;background:#f4f6f8;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}
.card{background:#fff;border:1px solid #e0e0e0;border-radius:12px;padding:40px;max-width:460px;text-align:center}
h1{font-size:19px}p{color:#666}</style></head>
<body><div class="card"><h1>Agreement ${esc(agreementNo)}</h1>
<p>${esc(serviceName)} · ${esc(clientName)}</p>
<p>The agreement is being prepared. Please try this link again in a little while.</p></div></body></html>`;

module.exports = { signPage: page, waitPage };

// Public agreement signing page — no login. Opened via the per-agreement sign_token link.
// Shows the consultant-uploaded scan of the printed bond paper. The client draws or types
// a signature; the page composites it onto the bottom signature area of the scan and
// submits the finished signed PDF. The server then marks the agreement Signed (locked).

const esc = (v) => String(v === undefined || v === null ? '' : v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const page = ({ token, agreementNo, serviceName, clientName, status, hasScan }) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign Agreement ${esc(agreementNo)}</title>
<script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js"></script>
<script src="https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js"></script>
<style>
  *{box-sizing:border-box} body{margin:0;font-family:Arial,Helvetica,sans-serif;background:#f4f6f8;color:#1a1a1a}
  .wrap{max-width:900px;margin:0 auto;padding:16px}
  .card{background:#fff;border:1px solid #e0e0e0;border-radius:12px;padding:18px;margin-bottom:14px}
  h1{font-size:20px;margin:0 0 4px} .sub{color:#666;font-size:14px;margin-bottom:12px}
  .badge{display:inline-block;padding:3px 10px;border-radius:20px;font-size:12px;font-weight:700;background:#fff3e0;color:#e65100}
  #doc{width:100%;background:#fff}
  #doc canvas{display:block;width:100%;height:auto;margin:0 auto 8px;border:1px solid #ddd}
  #doc img{display:block;width:100%;height:auto;margin:0 auto 8px;border:1px solid #ddd}
  .sigwrap{border:1.5px dashed #999;border-radius:8px;background:#fff;padding:8px;margin-top:6px}
  canvas#sig{width:100%;height:170px;touch-action:none;cursor:crosshair;display:block}
  input[type=text]{width:100%;padding:10px;border:1px solid #ccc;border-radius:8px;margin-top:8px;font-size:15px}
  button.go{width:100%;padding:13px;margin-top:12px;border:0;border-radius:8px;background:#0f9b8e;color:#fff;font-size:16px;font-weight:700;cursor:pointer}
  button.go:disabled{background:#aaa;cursor:default}
  .small{font-size:12px;color:#777;margin-top:8px;text-align:center}
  #msg{margin-top:10px;font-size:15px;font-weight:600;display:none}
  .done{text-align:center;padding:30px 10px}
  .done h2{color:#1b6e35}
  .wait{text-align:center;padding:40px 10px;color:#555}
  .dl{display:inline-block;margin-top:10px;padding:9px 18px;border:1px solid #0f9b8e;border-radius:8px;color:#0f9b8e;text-decoration:none;font-weight:700;font-size:14px}
  .dl:hover{background:#0f9b8e;color:#fff}
</style></head><body>
<div class="wrap">
  <div class="card">
    <h1>Service Agreement — ${esc(agreementNo)}</h1>
    <div class="sub">${esc(serviceName)} · Client: ${esc(clientName)} · <span class="badge">${esc(status)}</span></div>
    ${status === 'Generated' && hasScan ? `<a class="dl" href="${token}/scan" download>Download agreement</a>` : ''}
  </div>

  ${status === 'Signed' ? `
  <div class="card done"><h2>Thank you — agreement signed</h2><p>This agreement has already been signed and is locked.</p><a class="dl" href="${token}/signed-file" download>Download signed agreement</a></div>` : `
  ${!hasScan ? `
  <div class="card wait"><h2>Being prepared</h2><p>The agreement scan is being uploaded. Please try this link again later.</p></div>` : `
  <div class="card"><div id="doc"><p class="small">Loading agreement…</p></div></div>

  <div class="card" id="formCard">
    <label style="font-size:14px;font-weight:600">Your full name (as signed)</label>
    <input type="text" id="signerName" maxlength="120" placeholder="Full name">
    <div style="margin-top:12px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
        <label style="font-size:14px;font-weight:600">Signature — draw below or type your name</label>
        <button type="button" onclick="clearCanvas()" style="border:1px solid #ccc;background:#fff;border-radius:6px;padding:4px 10px;cursor:pointer">Clear</button>
      </div>
      <div class="sigwrap"><canvas id="sig"></canvas></div>
      <input type="text" id="typeName" maxlength="80" placeholder="Or type name here to render signature" oninput="renderTyped()">
    </div>
    <p class="small" style="text-align:left">Your signature will be placed in the signature area at the bottom of the agreement.</p>
    <button class="go" id="btnSign" onclick="submitSign()">Submit signature</button>
    <div id="msg"></div>
    <div class="small">This link is unique to this agreement. Once signed, the agreement cannot be changed.</div>
  </div>

  <div class="card done" id="doneCard" style="display:none">
    <h2>Thank you — agreement signed</h2>
    <p id="doneText"></p>
    <a class="dl" href="${token}/signed-file" download>Download signed agreement</a>
  </div>`}
  `}
</div>
<script>
const TOKEN = ${JSON.stringify(token)};
const SCAN_MIME = ${JSON.stringify(hasScan ? 'scan' : '')};
const BASE = location.pathname.replace(/\\/$/, '');
const pageCanvases = [];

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
async function loadScan(){
  const doc = document.getElementById('doc');
  if (!doc) return;
  try {
    const r = await fetch(BASE + '/scan');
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
// Signature stamp zone on the LAST page (fractions of page width/height).
// Tune these if the bond-paper signature box sits elsewhere.
// Measured from the generated agreement PDF (last page): the empty client signature
// box sits at ~80-84.3% height, ~11-41% width — above the "Signature of client" label
// and clear of the frame border at 88.5%.
const SIG = { x: 0.14, y: 0.80, w: 0.26, h: 0.043 };
function addSignatureGuide(){
  for (const last of pageCanvases){
    if (last.guide) continue;
    last.guide = true;
    const wrap = document.createElement('div');
    wrap.style.position = 'relative';
    last.canvas.parentNode.insertBefore(wrap, last.canvas);
    wrap.appendChild(last.canvas);
    const box = document.createElement('div');
    box.className = 'sigguide';
    box.style.cssText = 'position:absolute;left:' + (SIG.x*100) + '%;top:' + (SIG.y*100) + '%;width:' + (SIG.w*100) + '%;height:' + (SIG.h*100) + '%;border:2px dashed #e65100;background:rgba(230,81,0,0.06);pointer-events:none';
    box.innerHTML = '<span style="position:absolute;top:2px;left:6px;font-size:12px;color:#e65100;font-weight:700">Signature here</span>';
    wrap.appendChild(box);
  }
}
async function submitSign(){
  const name = document.getElementById('signerName').value.trim();
  if (name.length < 2) return msg('Enter your full name', false);
  if (!hasInk) return msg('Please draw or type your signature first', false);
  if (!pageCanvases.length) return msg('The agreement is still loading, try again', false);
  const btn = document.getElementById('btnSign'); btn.disabled = true;
  try {
    // stamp the signature into the signature area of EVERY page (the footer repeats)
    for (const pc of pageCanvases){
      const c = pc.canvas;
      const lc = c.getContext('2d');
      lc.drawImage(cv, c.width * SIG.x, c.height * SIG.y, c.width * SIG.w, c.height * SIG.h);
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
      body: JSON.stringify({ signed_pdf: signedPdf, signer_name: name, signature: cv.toDataURL('image/png') }) });
    const d = await r.json();
    if (!r.ok || !d.success) throw new Error(d.message || 'Could not save signature');
    document.querySelectorAll('#doc [data-sigguide], #doc .sigguide').forEach((n) => n.remove());
    const docCard = document.getElementById('doc')?.closest('.card');
    if (docCard) docCard.style.display = 'none';
    document.getElementById('formCard').style.display='none';
    document.getElementById('doneCard').style.display='block';
    document.getElementById('doneText').textContent = 'Signed as ' + name + '. This agreement is now locked.';
  } catch(e){ msg(e.message, false); btn.disabled = false; }
}
function msg(t, ok){ const m = document.getElementById('msg'); if(!m) return; m.style.display='block'; m.style.color = ok ? '#1b6e35' : '#c62828'; m.textContent = t; }

loadScan();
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

// Germany Opportunity Card service agreement, template version 1.
// The wording follows the Word agreement. Only these differ from it (for the lawyer to approve):
//  - missing spaces joined by mistake in the Word file were restored (e.g. "respectivecountry")
//  - "efW2Eforts" was corrected to "efforts"
//  - the refund line that stopped at "(An English test may be" now ends after "English language test."
//  - the label on the due-amount line reads "Due Date" (the Word file said "Paid Date")
// Blocked account amount and the refund clearing time are filled from the agreement's own fields.
const { esc, longDate, slashDate } = require('./html');
const { getBranch } = require('./branches');
const { renderWitnessBlock } = require('./witnesses');
const { invoiceDetailsRows } = require('./invoiceDetails');

const SERVICE_KEY = 'GOC';
const VERSION = 1;

const partyBlock = (f) => {
  const items = [
    { label: 'Customer ID', value: f.customer_id || '' },
    { label: 'Invoice reference', value: f.invoice_reference || '' },
    { label: 'Name', value: f.client_name || '' },
    { label: f.father_relationship || 'S/O', value: f.other_party_name || f.father_name || '' },
  ];
  if (f.date_of_birth) items.push({ label: 'D.O.B', value: slashDate(f.date_of_birth) });
  if (f.occupation) items.push({ label: 'Occupation', value: f.occupation });
  if (f.email) items.push({ label: 'Mail ID', value: f.email });
  if (f.phone) items.push({ label: 'Phone Number', value: f.phone });
  if (items.length % 2) items.push({ empty: true });
  items.push({ label: 'Residential address', value: f.address || '' });
  items.push({ label: 'Passport', value: f.passport_number || '' });
  return `<div class="sourcePartyGrid">${items.map((item) => (
    item.empty
      ? '<div class="sourcePartyItem empty"></div>'
      : `<div class="sourcePartyItem"><b>${esc(item.label)}:</b><span>${esc(item.value)}</span></div>`
  )).join('')}</div>`;
};

const renderEditableContentPage = (source, fields) => {
  const branch = getBranch(fields.branch_key);
  const values = {
    'agreement date': longDate(fields.agreement_date).replace(/<[^>]+>/g, ''),
    'blocked account amount': fields.blocked_account_text || '',
    'branch address': branch.address_lines.join(' '),
    'company name': branch.company_line.replace(/^M\/s /, ''),
    'jurisdiction city': branch.jurisdiction_city,
    'refund clearing time': fields.refund_days_text || '',
  };
  const text = String(source || '').replace(/\[([^\]]+)\]/g, (placeholder, label) => (
    Object.prototype.hasOwnProperty.call(values, label.trim().toLowerCase())
      ? values[label.trim().toLowerCase()]
      : placeholder
  ));
  const unresolved = [...new Set(text.match(/\[[^\]]+\]/g) || [])];
  if (unresolved.length) throw new Error(`Agreement GOC has unresolved placeholders: ${unresolved.join(', ')}`);

  const blocks = [];
  let paragraph = [];
  const flush = () => {
    if (!paragraph.length) return;
    blocks.push(`<p>${esc(paragraph.join(' '))}</p>`);
    paragraph = [];
  };
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line) { flush(); continue; }
    if (/^-\s+/.test(line)) {
      flush();
      const items = [];
      while (index < lines.length && /^-\s+/.test(lines[index])) {
        items.push(`<li>${esc(lines[index].replace(/^-\s+/, ''))}</li>`);
        index += 1;
      }
      index -= 1;
      blocks.push(`<ul class="dot">${items.join('')}</ul>`);
      continue;
    }
    if (
      /^[A-Z0-9][A-Z0-9 .():/-]*$/.test(line)
      || /^(?:\d+[.)]\s+)?(?:Terms and conditions|Scope of Services|Communications|Assessment|Guarantee of Visa|Fees Payable|Refund Policy|Blocked Account|Complaints|NOTICE|FORCE MAJEURE|Validity and Transfer|All disputes)\b/i.test(line)
      || /:\s*$/.test(line)
    ) {
      flush();
      blocks.push(`<p class="h"><u>${esc(line)}</u></p>`);
      continue;
    }
    if (/^(?:[a-z]\)|[A-Z]\.|[0-9]+\))\s*/.test(line)) {
      flush();
      blocks.push(`<p class="ind">${esc(line)}</p>`);
      continue;
    }
    paragraph.push(line);
  }
  flush();
  return blocks.join('');
};

const page1Terms = () => `
  <p>Here in after VJC Overseas is referred to as “First Party” and client is referred to as “Second Party".</p>
  <p>Whereas First Party is into Migration and Education consultancy services to countries such as Canada, Australia, USA &amp; Germany etc. offering integrated package of services to students/clients who wish to study/settle abroad for Education/immigration.</p>
  <p>Whereas Second Party is the student/immigrant who intend to apply for Germany Opportunity Card and approached the First Party for processing; AND Whereas First Party agreed for the same on the following:</p>
  <p class="h"><u>Terms and conditions of services:</u></p>
  <p class="ind">a) VJC Overseas would assist and guide you towards getting the visa for the respective country. However, the final decision is that of a visa granting authority based on the information / document evidence furnished in your visa application.</p>`;

const page1 = (f, sourcePage) => `
  <h1 class="title">GERMANY OPPORTUNITY CARD SERVICE AGREEMENT</h1>
  <p>This Deed of SERVICE AGREEMENT is made and executed on this day <b>${longDate(f.agreement_date)}</b> at ${esc(getBranch(f.branch_key).city)} between:</p>
  <p class="party"><b>${esc(getBranch(f.branch_key).company_line)},</b><br>
  ${getBranch(f.branch_key).address_lines.map(esc).join(' ')}</p>
  <p class="center"><b>And</b></p>
  ${partyBlock(f)}
  <div class="serviceDetailsTitle">Details of service</div>
  <div class="serviceDetailsTable">
    ${invoiceDetailsRows(f).map(({ label, value }) => `<div class="serviceDetailsRow"><b>${esc(label)}</b><span>${esc(value)}</span></div>`).join('')}
  </div>
  <p class="invoiceSourceNote">Service charges, approved discounts and codes, Visa / Third-Party Charges, GST, payments received, outstanding balance and due dates are automatically fetched from the approved invoice.</p>
  ${sourcePage === undefined ? page1Terms() : renderEditableContentPage(sourcePage, f)}`;

const page2 = () => `
  <p class="h"><u>Terms and conditions of services (continued):</u></p>
  <p class="ind">b) A Documents Checklist would be provided keeping in view the requirements of respective country’s visa authority.</p>
  <p class="ind">c) A Case Officer would be appointed to process the documentation part, which would assist you with preparing a file on a timely basis. VJC Overseas team or the assigned case officer would not prepare any document from our end but would guide / suggest the requirements and help you prepare them in the right way.</p>
  <p class="ind">d) Whilst VJC Overseas and its Consultants endeavor to offer the best possible advice, immigration laws, policies &amp; fees are subject to frequent change without prior notice and no responsibility is accepted for any errors in the guidance and information provided, typographic or otherwise.</p>
  <p class="ind">e) VJC Overseas does not and cannot make any guarantees in context of approval or validity of any visa application made by you or by VJC Overseas on your behalf. The power to grant or refuse visa applications vests solely with the Immigration authority of respective country only.</p>
  <p class="ind">f) VJC Overseas will assist you in a limited manner for filing application based on the information or documents provided by you and will not provide taxation, business, accounting, investment or other professional advice or services. VJC Overseas advises clients to seek separate independent professional advice regarding these matters.</p>
  <p class="ind">g) In case we cannot do process your application for the agreed country, we would give you service for the other possible country / process within our limits.</p>
  <p class="h"><u>Scope of Services:</u></p>
  <p class="ind">1) Visa slot Booking- (Processing time totally depends upon the Visa appointment slots availability)</p>
  <p class="ind">2) Resume Writing – EU standard and Cover letter</p>
  <p class="ind">3) Resume marketing assistance for Job search- Complimentary service. (VJC Overseas is not responsible for 100% Job assurance or positive responses or for Interview Scheduling, VJC will target the potential employers suiting your profile and maximize the scope to areas where there are opening in Germany)</p>
  <p class="ind">4) Visa form filling</p>
  <p class="h"><b><u>2. Communications:</u></b></p>
  <p class="ind">A. When you visit VJC Overseas, send an e-mail (s) to us or communicate with us through any other mode (s) of communication, you agree that all such communications (including agreements, notices, disclosure, etc.) satisfy all legal requirements to be in writing.</p>
  <p class="ind">B. We will communicate with you by e-mail or any other mode of communication. If you do not respond to any communication related to the provision of the Service within four (4) working weeks, VJC has the right to terminate the services.</p>`;

const page3 = () => `
  <p class="h"><b><u>2. Communications (continued):</u></b></p>
  <p class="ind">C. While VJC shall try its best to expedite file to the respective Embassy/VFS etc. as soon as possible, it’s also important to note that we take between 15-30 days to review all documents, after the client submits the entire documents before submitting the file either manually or online. Client agrees that he/she would not insist/put pressure to submit file which only would hamper visa acceptance chances.</p>
  <p class="ind">D. Once a client enrolls for process, he/she is expected to submit all the documents in 30 days’ time post signing the agreement. Failure to do so would invite additional charges/termination of services, which VJC management would think to be appropriate.</p>
  <p class="ind">E. VJC does not deal in any fraudulent documents including Education, fund maintenance, work experience etc. The client agrees VJC or any of its employees is not involved (directly or indirectly) in which manner it is possible for the same.</p>
  <p class="h"><b><u>3. Assessment</u></b></p>
  <p class="ind">a) The Assessment is specifically designed to provide you with a preliminary assessment of your ability to satisfy the Visa criteria for your selected visa/permit type. The client understands that the report was made based on the information that was provided by the client. This needs to be supported by valid documentation. As such you should not rely on this result alone as a true indication of your ability to apply for migration.</p>
  <p class="h"><b><u>4. Guarantee of Visa</u></b></p>
  <p class="ind">a) VJC is not part of any Immigration authority / High Commission. We are a private company and do not have the authority to grant you a visa of any kind. We can only assist and advise people who want to migrate or travel to their desired country. Please note that the final decision on all visa applications rests with the relevant Immigration authority in respective countries.</p>
  <p class="h"><b><u>5. Fees Payable</u></b></p>
  <p class="ind">a) Our fee DOES NOT include other costs which are part of the migration process such as Immigration application lodging fees, medical and police checks, translation of documents, notarization / attestation &amp; courier etc. As part of the Service (s) which is/are provided to you, an approximate indication of the fees, which form part of the process, will be set out for you, together with clarification as to when these costs are due.</p>`;

const page4 = (f) => `
  <p class="h"><b><u>Refund Policy:</u></b></p>
  <p>VJC Overseas will make all efforts by following the process and submitting the visa application but in an unlikely situation of the visa rejection, the below refund is applicable:</p>
  <ul class="dia">
    <li>100% Refund is applicable only to those applicants who had made a one-time payment for the full service and for the visa rejection caused due to documentation submitted to the consulate/Embassy is considered as inappropriate filing (Visa rejection proof is to be shared by client to verify the reason for rejection).</li>
    <li>Please Note: The client will be fully responsible if he fails to submit the documents as per the required formats given by VJC process teams and if there is any discrepancy in the amount mentioned in the Demand draft payable to the German consulate.</li>
    <li>100% Non-Refundable for the following reasons:</li>
  </ul>
  <ul class="dot">
    <li>If you sign up for the service but later change your mind for any personal reason and decide to withdraw.</li>
    <li>If you do not wish to continue with our services for any personal reasons.</li>
    <li>If you fail to furnish the required documents within the interview period.</li>
    <li>Failure to provide sufficient funds, if required for settlement or maintenance by the client, necessary for the process.</li>
    <li>Failure to Provide all required documents within 60 working Days, than First Party has right to place the Case on Temporary on Hold for 60 days and after Temporary Hold even if the Second Party does not submit the required documents to file the application, the First Party has right to close the Case Permanently.</li>
    <li>Submission of fraudulent documents.</li>
    <li>Prior violation of any immigration or visa law by the client or any of his or her family members included in the application (if applicable for Germany).</li>
    <li>Late submission of any additional documents requested by the concerned authority during the process at any stage.</li>
    <li>If the concerned visa authority implements any changes that affect your application.</li>
    <li>If the points have been reduced due to changes in the applicant’s profile.</li>
    <li>If the applicant is unable to achieve the required score in the English language test.</li>
    <li>If the partial service/consultation fee was paid.</li>
  </ul>
  <p>All the refund cases would be cleared in between <b>${esc(f.refund_days_text)}</b>.</p>
`;

const page5 = (f) => `
  <p class="h"><b>6. <u>Blocked Account</u>:</b> Blocked Account of <b>${esc(f.blocked_account_text)}</b> is mandatory for Germany Opportunity Card.</p>
  <p class="h"><b><u>7. Complaints:</u></b></p>
  <p class="ind">a) In case the user has any complaints regarding our services or processes, he/she can approach us and register the complaint. VJC Overseas Careers complaints are handled by a dedicated team responsible for resolving clients' queries and issues regarding VJC Overseas. This team ensures that complaints are addressed in the best possible manner and provides solutions that result in optimal service for clients.</p>
  <p class="ind">b) Only genuine complaints are entertained by our team. VJC Overseas Careers complaints that are not genuine, and are a result of the client’s own negligence, misunderstanding, or fault, will not be addressed by VJC Overseas. Such non-genuine complaints may include visa rejections due to non-submission of documents by the client, absence of the client on the interview date at the immigration office resulting in visa rejection, etc. In such cases, VJC Overseas Careers will not be responsible, and complaints relating to these issues will not be entertained.</p>
  <p class="ind">c) VJC Overseas has a dedicated divergence team that handles refund cases. The client agrees that under no circumstance will they seek assistance from any media and is bound by this agreement to refrain from posting any defamatory or derogatory content on websites (such as Consumer Court, Mouth Shut, etc.), internet blogs, social media, or any other platform that may bring disrepute to the brand image of VJC Overseas. Any violation will be dealt with strictly in an appropriate court of law.</p>
  <p class="ind">d) Both parties to this agreement mutually agreed to refer to all disputes arising out of this contract to the arbitrator. The provisions of arbitration and conciliation act 1996 as amended by the government from time to time will apply for adjudication of the disputes that may arise or referred to arbitrator by either of parties to the agreement. The jurisdiction of the civil court and all other courts is expressly barred for adjudicating the disputes arising out of this contract except referring to the dispute with the arbitrator. The fee of arbitrator shall be paid by the parties to the contract equally irrespective of whoever may approach for arbitration.</p>
  <p class="h"><b>8) NOTICE:</b></p>
  <p>Any notice, claim correspondence or other documents relating to this Agreement shall be in writing in the English language and shall be deemed to be duly given or made when delivered by registered post to the Party to which it is to be given or made at the following addresses:</p>
  <p><b>${esc(getBranch(f.branch_key).company_line.replace(/^M\/s /, ''))},<br>${getBranch(f.branch_key).address_lines.map(esc).join('<br>')}</b></p>
`;

const page6 = (f) => `
  <p class="h"><b>9) FORCE MAJEURE:</b></p>
  <p>If performance of this Agreement is prevented, restricted or interfered with by reason of acts of God, wars, revolution, civil commotion, acts of public enemy, embargo, epidemic, quarantine, acts of government (including state or local government) acting in their sovereign capacity, labor difficulties (including strikes, slowdowns, picketing or boycotts), or any other circumstances beyond the reasonable control of a Party and not involving any fault, misconduct or negligence of the Party affected (“Event of Force Majeure”), the Party affected, upon giving prompt notice to the other Party, shall be excused from such performance on a day-to-day basis during the continuance of such Event of Force Majeure provided, however, that the Party so affected shall use its best reasonable efforts to avoid or remove such causes of non-performance and both Parties shall proceed immediately with the performance of their obligations under this Agreement whenever such causes are removed or avoided, or such causes otherwise cease. It is agreed between the Parties that the effected party shall not be liable to pay the charges or any other charges payable pursuant to this Agreement for the period when the services cannot be performed.</p>
  <p class="h"><b>10) All disputes will be in the jurisdictions of ${esc(getBranch(f.branch_key).jurisdiction_city)}</b></p>
  <p class="h"><b>11) Validity and Transfer of Services:</b></p>
  <ul class="dot">
    <li>The agreement will be valid for 2 years from the date of execution of this agreement.</li>
    <li>If you wish to change / shift / transfer the process from one country to another/ change the service to another country, then you will have to pay 50% of the amount.</li>
  </ul>
  <p>This agreement is made on <b>${longDate(f.agreement_date)}</b> first mentioned above and the parties to this deed have put their signatures at their free will and consent and after going through all the terms and conditions before the following:</p>
  ${renderWitnessBlock(f)}`;

module.exports = {
  SERVICE_KEY,
  VERSION,
  pages: (f, sourcePages) => {
    if (sourcePages === undefined) return [page1(f), page2(), page3(), page4(f), page5(f), page6(f)];
    if (!Array.isArray(sourcePages) || sourcePages.length < 1) throw new Error('Agreement GOC needs at least one editable text page');
    const pages = [
      page1(f, sourcePages[0]),
      ...sourcePages.slice(1).map((page) => renderEditableContentPage(page, f)),
    ];
    pages[pages.length - 1] += renderWitnessBlock(f);
    return pages;
  },
};

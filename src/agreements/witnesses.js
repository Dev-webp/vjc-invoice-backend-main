const { esc } = require('./html');

const witnessLine = (number, name = '') => `<div class="witnessRow">
  <span>${number}.</span>${name ? `<span class="witnessName">${esc(name)}</span>` : ''}
  <span class="witnessLine"></span>
</div>`;

const renderWitnessBlock = (fields = {}) => `<div class="witnessBlock">
  <h2 class="witnessTitle">WITNESSES:</h2>
  <div class="witnessGrid">
    <div class="witnessParty"><strong>First Party:</strong>${witnessLine(1)}${witnessLine(2)}</div>
    <div class="witnessParty"><strong>Second party:</strong>${witnessLine(1, fields.witness_one)}${witnessLine(2, fields.witness_two)}</div>
  </div>
</div>`;

module.exports = { renderWitnessBlock };

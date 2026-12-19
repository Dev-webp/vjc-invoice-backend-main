// A4 print layout shared by every agreement template. All sizes are millimetres.
// The numbers below are the ones to adjust after the test print on real stamp paper and bond paper.
module.exports = {
  PAGE_W: 210,
  PAGE_H: 297,
  FRAME: 12,            // gap between the paper edge and the printed frame line
  PAD: 7,               // gap between the frame line and the text
  FOOTER_H: 20,         // signature space (stamped by hand) + label at the bottom of every page
  FOOT_BOTTOM: 34,      // label baseline distance from the bottom edge; matches the signed sample (about 261 mm from the top)
  PAGE1_TOP: 160,       // page 1 text starts here; the stamp paper's printed stamp is above this line
  BODY_TOP: 28,         // pages 2 onward: text starts here
};

// A4 print layout shared by every agreement template. All sizes are millimetres.
// The numbers below are the ones to adjust after the test print on real stamp paper and bond paper.
module.exports = {
  PAGE_W: 210,
  PAGE_H: 297,
  FRAME_T: 27, FRAME_B: 34, FRAME_L: 19, FRAME_R: 12, // printed border position, measured from the signed sample
  TEXT_L: 24, TEXT_R: 17,   // text margins from the paper edge (inside the border)
  FOOTER_H: 20,         // signature space (stamped by hand) + label at the bottom of every page
  FOOT_BOTTOM: 41,      // label baseline distance from the bottom edge; matches the signed sample (about 261 mm from the top)
  PAGE1_TOP: 157,       // page 1 text starts here; the stamp paper's printed stamp is above this line
  BODY_TOP: 32,         // pages 2 onward: text starts here
};

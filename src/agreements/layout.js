// Branded A4 layout shared by every agreement template. All sizes are millimetres.
module.exports = {
  PAGE_W: 210,
  PAGE_H: 297,
  FRAME_T: 27, FRAME_B: 34, FRAME_L: 19, FRAME_R: 12, // printed border position, measured from the signed sample
  TEXT_L: 16, TEXT_R: 16,   // text margins measured from the reference agreement
  FOOTER_H: 15,         // signature space (stamped by hand) + label at the bottom of every page
  FOOT_BOTTOM: 21,      // signature footer distance from the bottom edge
  PAGE1_TOP: 38,        // first-page text begins below the reference letterhead
  BODY_TOP: 38,         // first-page text begins below the letterhead
  CONTINUATION_BODY_TOP: 34, // leave room for the repeated agreement letterhead
};

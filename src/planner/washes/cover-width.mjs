// The overlap divisor uses pressed contact for separate marks and dry round Auto cuts. The BASE authored wash
// planner retains its full-bead accounting; importing the later authored-cut rule would mix in the deferred wash planner.
import {roundHalfWidth} from '../../physics/round-width.mjs';
import {TUFT} from '../../physics/tuft-section.mjs';
import {lanesOfPath,sweptPath} from '../config/zigzag-lanes.mjs';

/** Count contact discs after interpolating pressure; lifted travel never paints. */
export function contactSweeps(path,{pressed=true,separate=false}={}) {
  const points=pressed?path.map(q=>({...q,r:Math.max(.5,roundHalfWidth(q.r,q.p??1))})):path;
  return (separate?[points]:lanesOfPath(points)).map(sweptPath).map(points=>points.filter(q=>(q.p??1)>=TUFT.liftPressure)).filter(points=>points.length);
}

/**
 * @param {{ separate: boolean, intoWet: boolean, softened: boolean, kind?: string, round?: boolean, side?: boolean, authoredLane?: boolean }} stroke
 *   separate: a passage of separate marks; intoWet: laid into a wet bed; softened: its edge is softened by the plan;
 *   kind, round, side: the stroke's own kind and contact (a blade-held stroke is counted at its full contact).
 */
export const countedPressed = ({ separate, intoWet, softened, kind = 'sweep', round, side, authoredLane = false }) => {
  if (separate) return true;
  // BASE's authored wash lanes keep their existing full-bead divisor. The donor's authored-cut rule
  // belonged to its later wash planner; this port admits the independent Auto correction only.
  if (authoredLane) return false;
  // Wet paper transports pigment after contact; it does not press the tuft
  // wider. Counting the belly here divided a light point wash's charge by
  // sweeps that never touched it. The same contact width applies on wet/dry.
  if (kind !== 'sweep' && kind !== 'shoulder' && kind !== 'contour') return false;
  return Boolean(round) && (!side || kind === 'shoulder' || kind === 'contour');
};

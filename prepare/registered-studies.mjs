// The registry names each level. A command-line or author-supplied stack already has an explicit order.
export const STUDY_LEVELS = Object.freeze(['study_1', 'study_2', 'study_3']);

export function registeredStudies(record) {
  const byLevel = record.inputs?.studies;
  if (!byLevel || Array.isArray(byLevel) || Object.keys(byLevel).length !== STUDY_LEVELS.length) {
    throw new Error(`subject ${record.id}: register study_1, study_2 and study_3 with their measured detail`);
  }
  let previous = -1;
  return STUDY_LEVELS.map(level => {
    const study = byLevel[level];
    const filename = `${record.inputId ?? record.id}-${level}.png`;
    if (study?.path?.split('/').at(-1) !== filename) throw new Error(`subject ${record.id}: ${level} must name ${filename}`);
    if (!Number.isFinite(study.detail) || study.detail < 0 || study.detail > 1 || study.detail <= previous) {
      throw new Error(`subject ${record.id}: ${level} needs a measured detail share greater than the previous level`);
    }
    previous = study.detail;
    return study;
  });
}

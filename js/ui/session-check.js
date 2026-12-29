// This is a preview against the displayed whole-AU cap. Never change the week.
export function sessionCheck(lead, minutes, effort) {
  const day = lead?.limit;
  const cap = Math.floor(day?.safeCeiling);
  if (!day?.withinTarget || !Number.isSafeInteger(cap) || cap < 1
    || lead.zone === 'unknown' || day.gaps?.length) return null;

  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440
    || !Number.isInteger(effort) || effort < 1 || effort > 10) {
    return { message: 'Enter 1 to 1,440 whole minutes and an effort from 1 to 10.' };
  }
  const load = minutes * effort;
  const remaining = cap - load;
  if (remaining >= 0) {
    return { load, remaining, message: remaining === 0
      ? `${load} AU meets the cap exactly.`
      : `${load} AU is ${remaining} AU below the cap.` };
  }
  const maxMinutes = Math.floor(cap / effort);
  const change = maxMinutes
    ? `Trim ${minutes - maxMinutes} min to ${maxMinutes} min (${maxMinutes * effort} AU).`
    : 'Even one minute exceeds the cap at this effort.';
  return { load, remaining, message: `${load} AU is ${-remaining} AU over. ${change}` };
}

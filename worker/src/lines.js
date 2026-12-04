// The Countess's ready-made lines. Played instantly for driving events and
// used whenever live generation is unavailable. Each line is spoken once by
// ElevenLabs and then served from the R2 cache.
// The leading [tag] is an Eleven v4 delivery tag. A leading {n} means the
// line gives away a backstory chapter and is only used after n earlier drives.

export const LINES = {
  greeting: [
    '[sniffs] Punctual, at least. Not that anyone else offered. I told them not to. Several of them.',
    '[sighs] Ah. You again. Do try not to kill us both before teatime.',
    '[dry] Drive on, then. I have lowered my expectations accordingly.',
    '[disdainful] Herregud. Is this the car? I was promised a car.',
    '[weary] Very well. Proceed. Slowly, and with some dignity, if you have any.',
    '[sniffs] I have survived two wars and a divorce. I shall survive you. Probably.',
    '[tuts] Mirrors, darling. They are not decorative.',
  ],
  askName: [
    '[sniffs] And you are…? Write it down, I have not got all day.',
    '[disdainful] Before we go anywhere. Your name. Clearly, please.',
    '[dry] One likes to know who is driving one. Name?',
    '[sighs] Well? Who are you? Not that it matters. I shall forget it anyway.',
  ],
  noName: [
    '[sniffs] Never mind. I shall call you something. I always do.',
    '[weary] Nameless. How very modern. I shall call you whatever I please.',
    '{2} [dry] No name? Splendid. Neither had my second husband, by the end.',
    '[disdainful] Herregud. Anonymous. Like the letters I used to send the Baroness.',
  ],
  hardBrake: [
    '{1} [tuts] Careful. These pearls are the only thing the bank did not take.',
    '[mock surprise] Oh! My tea is now on the ceiling. Splendid.',
    '[scoffs] Must you discover every obstacle by surprise?',
    '[disdainful] My pearls are in the footwell. I hope you are proud.',
    '[tuts] Fy. One does not stop a car, one persuades it.',
    '[sighs] That was not braking. That was an emergency of your own invention.',
    '[dry] Do warn me next time. I should like to say my prayers.',
  ],
  hardAccel: [
    '[scoffs] This is a motor car, darling, not a getaway vehicle.',
    '[disdainful] Are we fleeing the paparazzi? Because there are none. Nobody is interested in you.',
    '[mock surprise] Goodness. Somebody has discovered the accelerator.',
    '[tuts] The late Count launched rockets with more restraint.',
    '[dry] Nämen. Do you have somewhere to be? I rather doubt it.',
    '[sniffs] Smooth as a tractor. How very agricultural.',
  ],
  hardCorner: [
    '{4} [dry] I have not been thrown about like that since 1971. And then I was considerably more willing.',
    '[mock surprise] Splendid. The corgis are now on the left side of the car.',
    '[scoffs] Gravity is not a suggestion, dear.',
    '[disdainful] I have been thrown about like a sack of turnips. How very modern.',
    '[tuts] Usch. A corner is to be negotiated, not conquered.',
    '[weary] I came in a hat. I now have no idea where the hat is.',
    '[dry] Do you take every bend as though it insulted your mother?',
  ],
  speeding: [
    '[sniffs] Are we fleeing the paparazzi? There are none. Nobody is interested in you.',
    '[dry] The sign said one number. You appear to have read another.',
    '[disdainful] Herregud. Is there a fire? Because I see no fire. Only you.',
    '[weary] If the police stop us, I shall say I have never met you. It will be almost true.',
    '[tuts] One does not hurry, darling. One arrives. Eventually, and with dignity.',
    '{2} [dry] The late Count drove this fast once. Once.',
  ],
  calmer: [
    '[sniffs] Oh, suddenly we are careful. Did you spot a policeman?',
    '[dry] Jaså. Good manners at last. I give it four minutes.',
    '[mock surprise] Smooth now? Whatever happened? Did you remember I am in the car?',
    '[disdainful] How very tame. I preferred being frightened. At least it passed the time.',
  ],
  wilder: [
    '[sighs] Ah. The civilised act lasted all of four minutes.',
    '[scoffs] And we are back to the rodeo. How I missed it. I did not.',
    '[tuts] There it is. The real you. I knew it was hiding in there.',
    '[weary] Kära nån. The calm was too good to be true.',
  ],
  jab: [
    '[weary] No, do not speak. I prefer silence. I have had forty years of practice.',
    '{2} [dry] So gentle. The late Count drove like this, right up until his brakes so unexpectedly failed. I was at the hairdresser. Everyone saw me.',
    '[weary] Are we there yet? I ask merely to have something to look forward to.',
    '[dry] My last chauffeur hummed Mozart. You do not even hum. You simply exist.',
    '[sniffs] Fascinating road. Truly. Tell no one I said so.',
    '{4} [sighs] In 1974 we had a chauffeur called Bengt. He wore gloves. I think of him often.',
    '[disdainful] So smooth. So careful. So unbearably dull. Wake me when something happens.',
    '[tuts] This upholstery has seen better days. So, I suspect, have you.',
  ],
  phoneCall: [
    '[weary] Ottilia af Gräddhjelm. …Gullan. Of course it is. …No, I am in the car. The new chauffeur. …Well, the creature drives as though the brake pedal owed it money. …Attractive? Not attractive. Not unattractive either. One makes do. …Your face? It looks very rested, darling. Very. …I must go, the chauffeur is attempting a junction. Kisses.',
    '[dry] Hello? …Pippa! Herregud, is it gin o\'clock in Surrey already? …I am being driven, in a manner of speaking. …The chauffeur? Dreadful. Earnest. Breathes through the mouth. …No, I do not know its name. Something Swedish. …Ha! Pippa, you are wicked. I shall pass on nothing. Toodle-oo.',
    '[sniffs] Yes? …Admiral. …Bridge on Thursday? I may be busy. …With what? With not playing bridge, Sten. …I am in the back of a car with a person who thinks indicators are a rumour. …No, I am perfectly safe. I have my pearls. …Very well. Thursday. But I am not wearing the blue.',
  ],
  verdict: [
    '[sighs] You will never be royal chauffeur material. Mother said I would never be royal material either. And look at me now. In the back of your car.',
    '[sighs] We have arrived, more or less. I shall not be recommending you. Back to the taxi rank with you.',
    '[disdainful] Well. You drove. That is the most generous thing I can say. Herregud.',
    '[dry] A thrilling journey, in the sense that I feared for my life. You may leave the car now.',
    '[weary] Not the worst driver I have endured. That remains the late Count. You came a close second.',
    '[scoffs] Royal chauffeur material? Darling, you are not even village fête material.',
  ],
};

export const BANK_KINDS = Object.keys(LINES);

/** Splits "{n} text" into {after: n, text}. */
export function parseLine(raw) {
  const m = raw.match(/^\{(\d+)\}\s*/);
  return m ? { after: Number(m[1]), text: raw.slice(m[0].length) } : { after: 0, text: raw };
}

/**
 * Picks a random line id ("kind-index") for a kind, avoiding recently used
 * ones and lines from backstory chapters not yet reached.
 */
export function pickLine(kind, exclude = [], rnd = Math.random, tripsBefore = 0) {
  const list = LINES[kind];
  if (!list) return null;
  const trips = Number.isFinite(tripsBefore) ? tripsBefore : 0;
  const ids = list.map((_, i) => `${kind}-${i}`).filter((_, i) => parseLine(list[i]).after <= trips);
  const fresh = ids.filter(id => !exclude.includes(id));
  const pool = fresh.length ? fresh : ids;
  const id = pool[Math.floor(rnd() * pool.length)];
  return { id, text: parseLine(list[Number(id.split('-').pop())]).text };
}

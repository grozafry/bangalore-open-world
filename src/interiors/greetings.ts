// Counter greetings and the order exchange: lines per kind of place (original text, no brand names) and the
// "player walked up" trigger. Pure. Bengaluru phrases carry the English in brackets; speech skips the brackets' parentheses.
import type { VenueType } from './schema';

export const GREETINGS: Record<VenueType, string[]> = {
  cafe: ['Hi! What would you like to have?', 'Welcome! Tell me, what can I get you?', 'Enu beku? (What would you like?)', 'Hello, what will it be today?'],
  restaurant: ['Welcome! What can I get you?', 'Yes saar, tell me.', 'Enu beku? (What would you like?)', 'Hello madam, what will you have?'],
  fast_food: ['Next! What can I get you?', 'Hi, ready to order?', 'Yes saar, tell me.', 'Next please, what would you like?'],
  bar: ['What are you drinking tonight?', 'Yes boss, what will it be?', 'Evening! What can I pour for you?', 'Enu beku? (What are you having?)'],
  bakery: ['Fresh puffs just out — what would you like?', 'Everything is fresh today. What shall I pack?', 'Yes madam, what can I give you?', 'Enu beku? (What would you like?)'],
  clothing: ['Looking for anything in particular?', 'Welcome! Please have a look around.', 'Yes saar, what size? (Tell me the size.)', 'Madam, shall I show you something?'],
  pharmacy: ['Yes, how can I help?', 'Prescription, madam?', 'Yes saar, tell me.', 'Enu beku? (What do you need?)'],
  grocery: ['What do you need, sir/madam?', 'Yes saar, tell me.', 'Namaskara! (Hello!) What do you need?', 'Anything else, madam?'],
  electronics: ['Yes sir, what are you looking for?', 'Tell me, saar, what do you need?', 'Namaskara! (Hello!) How can I help?', 'Yes madam, which one are you looking at?'],
  bank: ['Please take a token.', 'Yes, how can I help you today?', 'Namaskara! (Hello!) Please take a seat.', 'Next token, please.'],
  salon: ['Haircut? Please have a seat.', 'Welcome, madam. What service would you like?', 'Namaskara! (Hello!) Just a minute, please.', 'Yes saar, tell me what you need.'],
  office: ['Good morning. Badge, please.', 'Visitor? Please sign in here.', 'Namaskara! (Hello!) Who are you here to meet?', 'Morning! Lift is on the left.'],
  home: ['Oh, you are back.', 'Hm? Okay.', 'Ready ah? (Are you ready?)', 'Close the door, mosquitoes.'],
};

/** What the player says (generic items only, no real menus or prices). */
export const ORDER_LINES: Record<VenueType, string> = {
  cafe: 'One filter coffee, please.',
  restaurant: 'A table for two, and the vegetarian meal, please.',
  fast_food: 'One burger and a cold drink, please.',
  bar: 'One pint of beer, please.',
  bakery: 'Two puffs, please.',
  clothing: 'Do you have this in medium?',
  pharmacy: 'Something for a headache, please.',
  grocery: 'A litre of milk and a loaf of bread, please.',
  electronics: 'A phone charger, please.',
  bank: 'I would like to open an account.',
  salon: 'A haircut, please.',
  office: 'I have a meeting on this floor.',
  home: 'Anything to eat?',
};

export const REPLY_LINES = ['Sure, coming right up!', 'Okay saar, one minute.', 'Sure, just a moment.', 'Yes madam, coming right up.'];
export const HANDOVER_LINES: Record<VenueType, string> = {
  cafe: 'Here you go! Enjoy.', restaurant: 'Here you go, enjoy your meal.', fast_food: 'Here you go. Next!', bar: 'Here you go, cheers!',
  bakery: 'Here you go, fresh and hot.', clothing: 'Here you go, please try it on.', pharmacy: 'Here you go. Take care.',
  grocery: 'Here you go. Thank you, come again.', electronics: 'Here you go. Thank you.', bank: 'All done. Thank you.', salon: 'Please take a seat, I am ready.',
  office: 'Please go ahead.', home: 'There is rice in the cooker.',
};

export function greetingFor(kind: VenueType, n: number): string {
  const l = GREETINGS[kind];
  return l[((n % l.length) + l.length) % l.length];
}
export const replyFor = (n: number) => REPLY_LINES[((n % REPLY_LINES.length) + REPLY_LINES.length) % REPLY_LINES.length];

/** Text to speak: the brackets' parentheses are dropped so the English follows the local phrase. */
export const spokenText = (line: string) => line.replace(/[()]/g, '');

/**
 * Fires once when the player comes within `range` of a counter; fires again only after they went beyond `rearm`
 * and `cooldown` seconds have passed.
 */
export class GreetingTrigger {
  private armed = true;
  private cool = 0;
  constructor(readonly range = 2.5, readonly rearm = 4, readonly cooldown = 10) {}
  update(dt: number, dist: number): boolean {
    this.cool = Math.max(0, this.cool - dt);
    if (dist > this.rearm) this.armed = true;
    if (this.armed && this.cool === 0 && dist <= this.range) { this.armed = false; this.cool = this.cooldown; return true; }
    return false;
  }
  reset() { this.armed = true; this.cool = 0; }
}

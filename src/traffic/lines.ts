/**
 * Street talk, one data file. Original lines, friendly-cheeky, never insulting.
 * text = romanised line shown in the subtitle; gloss = its English meaning; tts = native-script text for a matching voice (optional).
 * lang = main language of the line (kn Kannada, hi Hindi, en English); most are mixed, as on the street.
 */
export type LineCat =
  | 'callout' | 'refuse' | 'rage' | 'bump' | 'argue' | 'ped' | 'bouncer'
  | 'chat' | 'phone' | 'shop' | 'honked' | 'punched' | 'shot_near' | 'scared';
export interface Line { cat: LineCat; lang: 'kn' | 'hi' | 'en'; text: string; gloss: string; tts?: string }

export const LINES: Line[] = [
  // auto drivers calling out
  { cat: 'callout', lang: 'kn', text: 'Auto beka? Elli hogbeku?', gloss: 'Need an auto? Where to?', tts: 'ಆಟೋ ಬೇಕಾ? ಎಲ್ಲಿ ಹೋಗಬೇಕು?' },
  { cat: 'callout', lang: 'hi', text: 'Kidhar jaana hai saar?', gloss: 'Where to, sir?', tts: 'किधर जाना है सर?' },
  { cat: 'callout', lang: 'kn', text: 'Meter? Meter illa, ondu-vare kodi', gloss: 'Meter? No meter, pay one and a half', tts: 'ಮೀಟರ್? ಮೀಟರ್ ಇಲ್ಲ, ಒಂದೂವರೆ ಕೊಡಿ' },
  { cat: 'callout', lang: 'kn', text: 'Indiranagar-aa? Bartini, bartini', gloss: "Indiranagar? I'll come, I'll come", tts: 'ಇಂದಿರಾನಗರನಾ? ಬರ್ತೀನಿ, ಬರ್ತೀನಿ' },
  { cat: 'callout', lang: 'kn', text: 'Return kaali barbeku saar, 50 extra', gloss: 'I have to come back empty, sir: 50 extra', tts: 'ರಿಟರ್ನ್ ಖಾಲಿ ಬರಬೇಕು ಸಾರ್, ಐವತ್ತು ಎಕ್ಸ್ಟ್ರಾ' },
  { cat: 'callout', lang: 'en', text: 'Auto, saar? Very near only, come come', gloss: 'Auto, sir? Very close, come come' },
  { cat: 'callout', lang: 'kn', text: 'Saar, saar! Bega bega, auto ide', gloss: "Sir, sir! Quick quick, the auto's here", tts: 'ಸಾರ್, ಸಾರ್! ಬೇಗ ಬೇಗ, ಆಟೋ ಇದೆ' },
  { cat: 'callout', lang: 'hi', text: 'Madam, auto chahiye? Baitho na', gloss: 'Madam, want an auto? Do get in', tts: 'मैडम, ऑटो चाहिए? बैठो ना' },
  { cat: 'refuse', lang: 'kn', text: 'Alli barolla saar', gloss: 'Not going there, sir', tts: 'ಅಲ್ಲಿ ಬರೊಲ್ಲ ಸಾರ್' },
  { cat: 'refuse', lang: 'kn', text: 'Ayyo, aa side traffic saar, barolla', gloss: "Oh, that side has traffic, sir, I won't come", tts: 'ಅಯ್ಯೋ, ಆ ಸೈಡ್ ಟ್ರಾಫಿಕ್ ಸಾರ್, ಬರೊಲ್ಲ' },
  // shouting at someone in the way
  { cat: 'rage', lang: 'kn', text: 'Side kodi!', gloss: 'Give way!', tts: 'ಸೈಡ್ ಕೊಡಿ!' },
  { cat: 'rage', lang: 'hi', text: 'Oye, hatt!', gloss: 'Hey, move!', tts: 'ओए, हट!' },
  { cat: 'rage', lang: 'kn', text: 'Kannu kaanalva?', gloss: "Can't you see?", tts: 'ಕಣ್ಣು ಕಾಣಲ್ವಾ?' },
  { cat: 'rage', lang: 'kn', text: 'Guru, road nalli nillbedi!', gloss: "Man, don't stand on the road!", tts: 'ಗುರು, ರೋಡ್ ನಲ್ಲಿ ನಿಲ್ಬೇಡಿ!' },
  { cat: 'rage', lang: 'hi', text: 'Arre bhai, raasta de na!', gloss: 'Hey brother, give way!', tts: 'अरे भाई, रास्ता दे ना!' },
  // low-speed bump or block by the player's vehicle
  { cat: 'bump', lang: 'kn', text: 'Ayyo! Nodi saar, nodi!', gloss: 'Oh no! Look, sir, look!', tts: 'ಅಯ್ಯೋ! ನೋಡಿ ಸಾರ್, ನೋಡಿ!' },
  { cat: 'bump', lang: 'hi', text: 'Dhyan se chalao yaar!', gloss: 'Drive carefully, friend!', tts: 'ध्यान से चलाओ यार!' },
  { cat: 'bump', lang: 'kn', text: 'Hey hey hey, swalpa nodi!', gloss: 'Hey hey hey, watch a little!', tts: 'ಹೇ ಹೇ ಹೇ, ಸ್ವಲ್ಪ ನೋಡಿ!' },
  // after a crash, standing by the vehicle
  { cat: 'argue', lang: 'kn', text: 'Nanna auto-ge enu aaytu nodi!', gloss: 'Look what happened to my vehicle!', tts: 'ನನ್ನ ಆಟೋಗೆ ಏನಾಯ್ತು ನೋಡಿ!' },
  { cat: 'argue', lang: 'kn', text: 'Ee tara drive maadidre hege saar?', gloss: 'How can you drive like this, sir?', tts: 'ಈ ತರ ಡ್ರೈವ್ ಮಾಡಿದ್ರೆ ಹೇಗೆ ಸಾರ್?' },
  { cat: 'argue', lang: 'hi', text: 'Dhyan kahan hai aapka?', gloss: 'Where is your attention?', tts: 'ध्यान कहाँ है आपका?' },
  { cat: 'argue', lang: 'en', text: 'Your mistake only, saar! Who will pay?', gloss: 'It is your mistake, sir! Who will pay?' },
  { cat: 'argue', lang: 'kn', text: 'Hogli bidi, adjust maadkolli', gloss: "Let it go, we'll adjust", tts: 'ಹೋಗ್ಲಿ ಬಿಡಿ, ಅಡ್ಜಸ್ಟ್ ಮಾಡ್ಕೊಳ್ಳಿ' },
  // pedestrians who get bumped or shoved
  { cat: 'ped', lang: 'kn', text: 'Swalpa adjust maadi', gloss: 'Adjust a little', tts: 'ಸ್ವಲ್ಪ ಅಡ್ಜಸ್ಟ್ ಮಾಡಿ' },
  { cat: 'ped', lang: 'kn', text: 'Enu guru?', gloss: "What's up, man?", tts: 'ಏನು ಗುರು?' },
  { cat: 'ped', lang: 'hi', text: 'Arey, dhyan se!', gloss: 'Hey, careful!', tts: 'अरे, ध्यान से!' },
  { cat: 'ped', lang: 'en', text: 'Hello, see where you are going!', gloss: 'Hello, see where you are going!' },
  // bouncers at a bar door
  { cat: 'bouncer', lang: 'en', text: 'Evening boss. ID please.', gloss: 'Evening boss. ID please.' },
  { cat: 'bouncer', lang: 'hi', text: 'Ruko bhai, ID dikhao', gloss: 'Wait, brother, show your ID', tts: 'रुको भाई, आईडी दिखाओ' },
  { cat: 'bouncer', lang: 'kn', text: 'Saar, ID torsi, aamele olage hogi', gloss: 'Sir, show your ID, then go in', tts: 'ಸಾರ್, ಐಡಿ ತೋರಿಸಿ, ಆಮೇಲೆ ಒಳಗೆ ಹೋಗಿ' },
  { cat: 'bouncer', lang: 'en', text: 'All good, go ahead. Enjoy.', gloss: 'All good, go ahead. Enjoy.' },
  { cat: 'bouncer', lang: 'hi', text: 'Theek hai, andar jao. No fighting, haan?', gloss: 'Okay, go in. No fighting, okay?', tts: 'ठीक है, अंदर जाओ। नो फाइटिंग, हाँ?' },
  // pedestrians chatting as they pass the player
  { cat: 'chat', lang: 'kn', text: 'Oota aayta?', gloss: 'Had lunch?', tts: 'ಊಟ ಆಯ್ತಾ?' },
  { cat: 'chat', lang: 'kn', text: 'Ivattu thumba traffic guru', gloss: 'So much traffic today, man', tts: 'ಇವತ್ತು ತುಂಬಾ ಟ್ರಾಫಿಕ್ ಗುರು' },
  { cat: 'chat', lang: 'hi', text: 'Chal, chai peete hain', gloss: "Come on, let's have tea", tts: 'चल, चाय पीते हैं' },
  { cat: 'chat', lang: 'en', text: 'Bro, that new cafe is too good only', gloss: 'Bro, that new cafe is really good' },
  { cat: 'chat', lang: 'kn', text: 'Maga, weekend plan enu?', gloss: "Dude, what's the weekend plan?", tts: 'ಮಗ, ವೀಕೆಂಡ್ ಪ್ಲಾನ್ ಏನು?' },
  { cat: 'chat', lang: 'hi', text: 'Yaar, aaj phir baarish hogi kya?', gloss: 'Will it rain again today, man?', tts: 'यार, आज फिर बारिश होगी क्या?' },
  { cat: 'chat', lang: 'en', text: 'Metro or auto? Metro only, faster.', gloss: 'Metro or auto? Metro, it is faster.' },
  { cat: 'chat', lang: 'kn', text: 'Sakkat bisilu, alva?', gloss: 'Super hot sun, right?', tts: 'ಸಕ್ಕತ್ ಬಿಸಿಲು, ಅಲ್ವಾ?' },
  { cat: 'chat', lang: 'kn', text: 'Bega baa, late aaytu', gloss: "Come quick, we're late", tts: 'ಬೇಗ ಬಾ, ಲೇಟ್ ಆಯ್ತು' },
  { cat: 'chat', lang: 'kn', text: 'Darshini-ge hogona, idli vade', gloss: "Let's go to the darshini, idli vada", tts: 'ದರ್ಶಿನಿಗೆ ಹೋಗೋಣ, ಇಡ್ಲಿ ವಡೆ' },
  // pedestrians on the phone
  { cat: 'phone', lang: 'kn', text: 'Haan, haan, bartini... ten minutes', gloss: "Yes, yes, I'm coming... ten minutes", tts: 'ಹಾಂ, ಹಾಂ, ಬರ್ತೀನಿ... ಟೆನ್ ಮಿನಿಟ್ಸ್' },
  { cat: 'phone', lang: 'en', text: 'Hello? Hello? Network illa, wait wait', gloss: 'Hello? Hello? No network, wait' },
  { cat: 'phone', lang: 'hi', text: 'Haan mummy, khaana kha liya', gloss: 'Yes mum, I have eaten', tts: 'हाँ मम्मी, खाना खा लिया' },
  { cat: 'phone', lang: 'en', text: "Boss, stuck in traffic, start the call without me", gloss: "Boss, I'm stuck in traffic, start the call without me" },
  { cat: 'phone', lang: 'kn', text: 'Amma, ivattu late aagutte', gloss: "Mum, I'll be late today", tts: 'ಅಮ್ಮ, ಇವತ್ತು ಲೇಟ್ ಆಗುತ್ತೆ' },
  { cat: 'phone', lang: 'hi', text: 'Bhai, location bhej na', gloss: 'Bro, send me the location', tts: 'भाई, लोकेशन भेज ना' },
  { cat: 'phone', lang: 'en', text: "Yes, I'm on 100 Feet Road only, near the signal", gloss: "Yes, I'm right on 100 Feet Road, near the signal" },
  // shopkeepers calling people in
  { cat: 'shop', lang: 'kn', text: 'Banni, banni! Olage banni', gloss: 'Come, come! Come inside', tts: 'ಬನ್ನಿ, ಬನ್ನಿ! ಒಳಗೆ ಬನ್ನಿ' },
  { cat: 'shop', lang: 'kn', text: 'Banni saar, nodi, fresh stock', gloss: 'Come sir, have a look, fresh stock', tts: 'ಬನ್ನಿ ಸಾರ್, ನೋಡಿ, ಫ್ರೆಶ್ ಸ್ಟಾಕ್' },
  { cat: 'shop', lang: 'hi', text: 'Aaiye, aaiye! Dekhne ka paisa nahi', gloss: 'Come in, come in! Looking is free', tts: 'आइए, आइए! देखने का पैसा नहीं' },
  { cat: 'shop', lang: 'en', text: 'Madam, new collection came today only!', gloss: 'Madam, the new collection came in today!' },
  { cat: 'shop', lang: 'kn', text: 'Bisi bisi coffee ide, banni', gloss: 'Piping hot coffee here, come', tts: 'ಬಿಸಿ ಬಿಸಿ ಕಾಫಿ ಇದೆ, ಬನ್ನಿ' },
  { cat: 'shop', lang: 'en', text: 'Best price, saar. For you, special discount.', gloss: 'Best price, sir. A special discount for you.' },
  // a pedestrian the player honks at
  { cat: 'honked', lang: 'kn', text: 'Horn yaake guru? Nodtidini!', gloss: 'Why the horn, man? I can see!', tts: 'ಹಾರ್ನ್ ಯಾಕೆ ಗುರು? ನೋಡ್ತಿದೀನಿ!' },
  { cat: 'honked', lang: 'hi', text: 'Arre, bajaate hi rahoge kya?', gloss: 'Hey, will you keep honking?', tts: 'अरे, बजाते ही रहोगे क्या?' },
  { cat: 'honked', lang: 'en', text: 'Okay okay, going, relax!', gloss: 'Okay okay, going, relax!' },
  { cat: 'honked', lang: 'kn', text: 'Swalpa taalme, saar', gloss: 'A little patience, sir', tts: 'ಸ್ವಲ್ಪ ತಾಳ್ಮೆ, ಸಾರ್' },
  // reactions for fights and gunshots (sayReaction in voice.ts)
  { cat: 'punched', lang: 'kn', text: 'Ayyo! Yaake hodedya?', gloss: 'Ow! Why did you hit me?', tts: 'ಅಯ್ಯೋ! ಯಾಕೆ ಹೊಡೆದ್ಯ?' },
  { cat: 'punched', lang: 'hi', text: 'Arre! Dimaag kharab hai kya?', gloss: 'Hey! Have you lost it?', tts: 'अरे! दिमाग खराब है क्या?' },
  { cat: 'punched', lang: 'en', text: 'Ow! What is your problem, man?', gloss: 'Ow! What is your problem, man?' },
  { cat: 'punched', lang: 'kn', text: 'Police kareethini nodu!', gloss: "I'll call the police, you'll see!", tts: 'ಪೊಲೀಸ್ ಕರೀತೀನಿ ನೋಡು!' },
  { cat: 'shot_near', lang: 'kn', text: 'Ayyayyo! Odi, odi!', gloss: 'Oh no! Run, run!', tts: 'ಅಯ್ಯಯ್ಯೋ! ಓಡಿ, ಓಡಿ!' },
  { cat: 'shot_near', lang: 'hi', text: 'Bhaago! Goli chal rahi hai!', gloss: "Run! Someone's shooting!", tts: 'भागो! गोली चल रही है!' },
  { cat: 'shot_near', lang: 'en', text: 'Was that a gun?! Everybody run!', gloss: 'Was that a gun?! Everybody run!' },
  { cat: 'shot_near', lang: 'kn', text: 'Devre! Enu aagtide?', gloss: 'God! What is happening?', tts: 'ದೇವ್ರೇ! ಏನು ಆಗ್ತಿದೆ?' },
  { cat: 'scared', lang: 'kn', text: 'Ayyo, bidi nanna!', gloss: 'Oh no, leave me alone!', tts: 'ಅಯ್ಯೋ, ಬಿಡಿ ನನ್ನ!' },
  { cat: 'scared', lang: 'hi', text: 'Bachao! Koi toh roko isko!', gloss: 'Help! Someone stop him!', tts: 'बचाओ! कोई तो रोको इसको!' },
  { cat: 'scared', lang: 'en', text: 'Stay back! I am calling the police!', gloss: 'Stay back! I am calling the police!' },
  { cat: 'scared', lang: 'kn', text: 'Hogappa, nange yaake tension?', gloss: 'Go away, why give me this tension?', tts: 'ಹೋಗಪ್ಪ, ನನಗೆ ಯಾಕೆ ಟೆನ್ಷನ್?' },
];

/** Who says a category (subtitle speaker tag) and how likely that speaker is a man when the avatar is not known. */
export const SPEAKER: Record<LineCat, { tag: string; male: number }> = {
  callout: { tag: 'Auto driver', male: 1 }, refuse: { tag: 'Auto driver', male: 1 },
  rage: { tag: 'Driver', male: 0.85 }, bump: { tag: 'Driver', male: 0.85 }, argue: { tag: 'Driver', male: 0.85 },
  ped: { tag: 'Passer-by', male: 0.5 }, bouncer: { tag: 'Bouncer', male: 1 },
  chat: { tag: 'Passer-by', male: 0.5 }, phone: { tag: 'On the phone', male: 0.5 }, shop: { tag: 'Shopkeeper', male: 0.7 },
  honked: { tag: 'Passer-by', male: 0.5 }, punched: { tag: 'Passer-by', male: 0.5 }, shot_near: { tag: 'Passer-by', male: 0.5 }, scared: { tag: 'Passer-by', male: 0.5 },
};

export function linesOf(cat: LineCat): Line[] { return LINES.filter((l) => l.cat === cat); }

export function pickLine(cat: LineCat, rand: () => number = Math.random): Line {
  const l = linesOf(cat);
  return l[Math.floor(rand() * l.length) % l.length];
}

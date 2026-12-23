import type { Attachment, ConversationEvent } from "../../packages/protocol/src/index.ts";
import type { StoredConversation } from "../../packages/core/src/conversation/store.ts";
import { newId } from "../../packages/core/src/storage/ids.ts";
import type { UserSpace } from "../../packages/core/src/users/space.ts";

export type Said = { text: string; who?: "user" | "assistant"; at?: string; attachments?: Partial<Attachment>[] };
type Body = Parameters<UserSpace["createConversation"]>[0];

/** Writes a chat as if it had been held at that time: the person and the assistant in turn. */
export function writeChat(space: UserSpace, { title = "", at, said, archived = false, ...over }: { title?: string; at: string; said: readonly (string | Said)[]; archived?: boolean } & Partial<Body>): StoredConversation & { events: string[] } {
  const { id } = space.createConversation({
    kind: "chat", pinned: false, incognito: false, workspaceId: null, projectId: null, model: { connectionId: "none", model: "none" }, window: "chat", effort: "off", mode: "ask", instructions: "", ...over,
  } as Body);
  const store = space.storeFor(id), events: string[] = [];
  let last = at;
  for (const [index, each] of said.entries()) {
    const entry = typeof each === "string" ? { text: each } : each, kind = entry.who ?? (index % 2 ? "assistant" : "user");
    last = entry.at ?? last;
    const event = { id: newId(), conversationId: id, seq: index, parentId: events.at(-1) ?? null, at: last, kind };
    const attachments = (entry.attachments ?? []).map((file) => ({ id: newId(), name: "file", mediaType: "text/plain", bytes: 1, private: false, delivery: "text", note: "", ...file }));
    store.putCopy({ ...event, body: kind === "user" ? { text: entry.text, attachments } : { text: entry.text, reasoning: "", toolCalls: [], model: "none", finish: "stop" } } as ConversationEvent);
    events.push(event.id);
  }
  store.setHead(id, events.at(-1) ?? null);
  store.update(id, { ...(title ? { title } : {}), archived });
  store.db.run("UPDATE conversations SET created_at = ?, updated_at = ? WHERE id = ?", at, last, id);
  return { ...store.get(id), events };
}

/** The day the questions are asked on: a Tuesday. */
export const askedOn = new Date("2026-12-22T11:00:00Z");

/** 200 chats of one invented person: how many days ago, the title, what they wrote, what the assistant answered. */
const written = `
49|Greenhouse heating|Which heater suits a small greenhouse of six square metres?|A 2 kW fan heater with a frost thermostat is enough. We settled on the one with the stainless housing.
62|Garden budget|How much should I set aside for the garden next year?|About 600 euros: 250 for plants, 200 for soil and compost, the rest for tools.
12|Tomato varieties|Which tomatoes ripen early outdoors?|Matina and Stupice ripen first, both in early July if planted after the last frost.
71|Compost smells|My compost heap stinks. What went wrong?|It is too wet and lacks brown material. Mix in cardboard and turn it weekly.
203|Slugs on lettuce|Slugs eat all my lettuce at night.|Copper tape around the raised bed works, and nematodes in spring keep the number down.
330|Pruning the apple tree|When do I prune an old apple tree?|In late winter on a dry day, never more than a third of the crown at once.
155|Rain barrel|How do I connect two rain barrels?|Join them at the bottom with a hose and two tank connectors, so they fill evenly.
98|Hedge height|How tall may my hedge be at the neighbour's fence?|Many places allow two metres; ask your council, since the distance to the border matters.
301|Raised bed wood|Which timber lasts longest for a raised bed?|Larch or Douglas fir, about ten years untreated. Line the inside with pond foil.
187|Lavender dying|My lavender turned brown after winter.|Wet roots kill it, not the cold. Move it to sandy ground and cut it back in August.
20|Balcony tiles|Can I lay tiles on the balcony without glue?|Yes, click tiles on a flat floor. Leave a gap of one centimetre at the walls.
25|Dripping tap|The kitchen tap drips all night.|The ceramic cartridge is worn. Shut the water off below the sink and replace it with a 35 millimetre one.
140|Squeaky stairs|How do I silence creaking stairs?|Talcum powder between the boards helps for a while; screws from below last longer.
210|Bathroom mould|Black spots keep coming back in the shower corner.|Scrape out the silicone, treat it with alcohol and seal it again. Air the room for ten minutes after each shower.
260|Loft insulation|How thick should the insulation in the loft be?|At least 24 centimetres of mineral wool, with a vapour barrier on the warm side.
82|Boiler pressure|The boiler shows 0.6 bar. Is that bad?|Top it up to 1.5 bar while the system is cold. If it falls again within weeks, look for a leak.
400|Painting radiators|Can radiators be painted?|With radiator enamel, when they are cold, in two thin coats.
35|Smart thermostat|Is a smart thermostat worth it in a flat?|It saves around eight percent if nobody is home during the day.
133|Wobbly table|One leg of the dining table is loose.|Wood glue in the joint and a clamp for a day. Add a corner bracket if it is used by children.
220|Blocked drain|The shower drains slowly.|Hair in the trap. Pull it out with a plastic strip; leave chemical cleaners alone.
285|Window seals|There is a draught at the bedroom window.|Replace the rubber seals. Measure the groove first, 4 millimetres is common.
54|Hanging a shelf|Which plugs for a shelf on plasterboard?|Hollow wall anchors, at least four of them, and no more than 15 kilograms.
500|Doorbell without wires|What should I look for in a wireless doorbell?|One that makes its own power from the push, so there is no battery outdoors.
17|Lamp flickers|The LED lamp flickers on the dimmer.|The dimmer expects more load. Use one made for LEDs with a minimum of 3 watts.
111|Noisy fridge|Why does the fridge hum louder than before?|Dust on the coils at the back. Vacuum them and check that it stands level.
41|Trip to Porto|We have four days in Porto in spring. What should we see?|Ribeira, the Lello bookshop early in the morning, and a day on the Douro by train to Pinhao.
46|Night train to Vienna|Is there a sleeper from Hamburg to Vienna?|Yes, it leaves at 20:15 and arrives at 9:19. Book the couchette for four, it is 79 euros each.
90|Packing for Iceland|What do I pack for Iceland in October?|Waterproof trousers, wool layers, a swimsuit for the hot springs and a sleeping mask.
120|Passport renewal|My passport expires in seven months. Can I still travel?|Most countries want six months from the day you enter. Renew it now, it takes five weeks.
300|Camping stove|Which stove for a week of hiking?|A small gas burner with a 230 gram cartridge. Two people need about 60 grams a day.
365|Ferry to Gotland|How do I get to Gotland with a car?|From Nynashamn by ferry, three hours and fifteen minutes. Book the car deck early in July.
158|Jet lag|How do I beat jet lag after Tokyo?|Daylight in the morning, no nap longer than 20 minutes, and dinner at local time.
230|Travel insurance|Do I need insurance for a trip inside Europe?|The health card covers doctors, but not the flight home. A yearly policy costs about 15 euros.
275|Hostel in Lisbon|Find me a quiet place to stay in Lisbon.|Stay in Estrela rather than Bairro Alto; the bars there close at three.
444|Cycling along the Danube|How many days for Passau to Vienna by bike?|Six easy days of 50 to 60 kilometres. The north bank is quieter until Linz.
76|Rental car deposit|The rental firm wants a deposit of 1,200 euros.|That is usual without their own cover. Photograph every scratch before you drive off.
33|Museum tickets Madrid|When is the Prado free?|The last two hours of each day. The queue is shortest on Sundays after 18:00.
510|Winter tyres abroad|Do I need snow tyres in Austria?|From November to mid April when there is snow or ice on the road.
61|Dog on the train|May my dog travel on the high speed train?|In a carrier for free; bigger dogs need a ticket at half price, a lead and a muzzle.
14|Weekend in Ghent|What can we do in Ghent with a toddler?|The castle, a boat on the canals and the city farm. Everything is within a short walk.
9|Bread too dense|My sourdough is heavy and flat.|It was not proofed long enough. Wait until the dough has grown by half, at 24 degrees about five hours.
29|Lentil soup|A simple lentil soup for six people?|400 grams of brown lentils, carrots, celery, a bay leaf and a splash of vinegar at the end.
53|Pancakes without egg|How do I make pancakes without eggs?|One mashed banana replaces two eggs. Rest the batter for 15 minutes.
104|Cast iron pan|How do I care for a cast iron pan?|No soap for long, dry it at once and rub in a drop of oil while it is warm.
170|Pickled cucumbers|How much salt for fermented cucumbers?|Three percent of the water by weight, and an oak leaf to keep them crisp.
215|Risotto stirring|Must risotto be stirred all the time?|No, every two minutes is enough if the pan is wide and the stock hot.
250|Freezing herbs|Can I freeze basil?|Blend it with oil and freeze it in an ice cube tray. Whole leaves turn black.
290|Birthday cake for twenty|I need a cake for twenty guests.|A tray bake with lemon, 30 by 40 centimetres, cut into 24 pieces. Double the glaze.
345|Coffee too bitter|My filter coffee tastes bitter.|Grind coarser and use water at 93 degrees. 60 grams for a litre is a good start.
37|Knife sharpening|What angle for a Japanese kitchen knife?|15 degrees on each side, first on a 1000 stone, then on 3000.
67|Vegetarian barbecue|What do I grill for friends who eat no meat?|Halloumi, corn on the cob, stuffed peppers and mushrooms with garlic butter.
180|Yoghurt at home|Can I make yoghurt without a machine?|Warm milk to 43 degrees, stir in two spoons of yoghurt and keep it in the oven with the light on.
410|Jam did not set|My strawberry jam stayed runny.|Strawberries have little pectin. Boil it again with the juice of a lemon for five minutes.
88|Rice cooker|Is a rice cooker worth the space?|If you eat rice three times a week. The small one for three cups is plenty for two people.
22|Christmas menu|What shall I cook for Christmas Eve for eight?|Smoked trout to begin, then roast duck with red cabbage, and a cold orange parfait you can make the day before.
44|Python virtual environments|How do I keep Python packages of two projects apart?|One virtual environment for each: python -m venv .venv, then activate it before pip install.
58|Git rebase or merge|Should we rebase or merge feature branches?|Rebase your own branch before review, merge into main with a merge commit so the history shows the feature.
73|Regex for dates|I need a pattern for dates such as 2026-03-14.|Use four digits, a dash, two digits, a dash, two digits, with word borders on both sides, and check the month in code.
95|Docker disk full|Docker has eaten 80 GB of my disk.|Run docker system prune with volumes left out, and limit the log size of each container.
116|Postgres slow query|A query on the orders table takes nine seconds.|It scans the whole table. An index on customer and date brings it down to milliseconds.
136|Backup strategy|How should I back up the family photos?|Three copies on two kinds of storage, one of them outside the house. A disk at your sister's place is fine.
162|Raspberry Pi as a server|Can a Raspberry Pi run our calendar and files?|Yes for four people. Use an SSD rather than a memory card, which wears out.
195|Router placement|The signal is weak in the study.|Put the router in the hall, high up and away from the microwave. A cable to the study beats any repeater.
240|Password manager|Which way should the family share passwords?|A shared vault in one password manager, and a printed emergency sheet in the safe.
270|TypeScript enums|Enum or union of strings in TypeScript?|A union of string literals: nothing remains at run time and the editor completes it.
310|CSS grid layout|How do I make three equal columns that wrap?|repeat with auto-fit and minmax of 240 pixels and 1fr does it without media queries.
350|Shell loop over files|How do I rename all files from JPG to jpg?|A for loop over the files with mv and the ending cut by parameter expansion.
390|NAS noise|My NAS is too loud in the living room.|Set the disks to sleep after 20 minutes and put felt feet under the case.
430|Unit test names|How should I name tests?|After what someone can rely on, not after the function they call.
470|Printer offline|The printer shows as offline though it is on.|It got a new address. Give it a fixed one in the router and add it again.
11|Laptop battery|My laptop lasts only two hours now.|The battery holds 61 percent of its first capacity. A new one costs 70 euros and takes four screws.
27|Webhook signature|How do I check that a webhook is genuine?|Compute the HMAC of the raw body with the shared secret and compare in constant time.
48|Spreadsheet formula|How do I sum only the rows of one month?|SUMIFS with two conditions on the date: from the first of the month and before the first of the next.
63|Dark theme colours|Which grey for the background of a dark theme?|Not pure black. Try 18 percent lightness and lift surfaces by three percent each.
85|Database migration order|Two of us added a migration with the same number.|Give the later one the next free number and add a test that refuses doubles.
100|Rust lifetimes|What does the lifetime a mean in this function?|The returned reference lives no longer than the argument it was taken from.
19|Letter to the landlord|Help me write to the landlord about the broken lift.|Dear Ms Kramer, the lift has been out of order since 24 November. Please name a date for the repair.
38|Rent increase|My rent goes up by 14 percent. Is that allowed?|Check the local index first. In many towns the limit is 15 percent within three years, so earlier rises count.
56|Cancelling the gym|How do I get out of my gym contract?|In writing, with a month's notice to the end of the term. Send it by registered post and keep the slip.
79|Tax return deadline|Until when must I file my tax return?|By 31 July, or by the end of February the year after next if an adviser does it.
102|Home office deduction|Can I deduct the study in my flat?|Only if it is used almost entirely for work. Otherwise claim the flat rate of 6 euros a day.
130|Car insurance change|When can I switch my car insurance?|The notice must arrive by 30 November. After a price rise you have one more month.
165|Will and testament|Does a will have to be typed?|The other way round: without a notary it must be written by hand, dated and signed.
198|Parental benefit|How long do we get parental benefit?|Twelve months together, fourteen if both of you take at least two.
235|Warranty on the washing machine|The washing machine broke after 14 months.|The shop is liable for two years. After the first year you may have to show that the fault was there.
265|Noise at night|The neighbours play music until two in the morning.|Keep a log for two weeks, talk to them once, then write to the house management.
295|Lost parcel|A parcel is marked as delivered but it is not here.|Ask the sender to open an inquiry; the shop carries the risk until it is in your hands.
360|Power of attorney|My mother wants me to handle her bank matters.|Use the bank's own form and sign it at the branch together. Add a health directive while you are at it.
420|Phone contract|How do I end my phone contract and keep the number?|Give notice, then ask the new provider to take the number up to a month after the end.
31|Pension gap|How large is my pension gap?|With 2,900 a month today you will miss about 700. Saving 180 a month from now closes most of it.
52|Emergency fund|How much money should I keep at hand?|Three months of spending, about 6,000 for you, in an account you can reach at once.
69|Index funds|Is one world fund enough?|For a start yes: 1,500 companies in one fund, low costs. Add bonds as you get closer to needing the money.
92|Mortgage rates|Fix the mortgage for ten or for fifteen years?|Fifteen costs 0.3 points more. You can still leave after ten with six months' notice.
125|Splitting bills|How do we share costs fairly as a couple?|In proportion to income into one joint account, the rest stays with each of you.
148|Electricity price|Our electricity bill rose to 140 a month.|You pay 41 cents. Offers for new customers are at 29, so switching saves about 380 a year.
13|Backache at the desk|My lower back hurts after sitting all day.|Raise the screen, stand up every half hour, and do the cat and the bridge each morning.
36|Couch to five kilometres|I want to run five kilometres by summer.|Three times a week, first one minute running and two walking. After nine weeks you run half an hour.
57|Sleep at four|I wake at four and cannot sleep again.|Get up after 20 minutes, read in dim light, and stop coffee after noon.
80|Blood test values|What does a ferritin of 14 mean?|Your iron stores are low. Ask your doctor about tablets, best taken with orange juice.
106|Pollen season|When does birch pollen stop?|In the middle of May in most years. Shower in the evening and keep the window shut in the morning.
144|Swollen knee|My knee is swollen after football.|Rest, ice and a bandage for two days. If you cannot put weight on it, have it looked at.
175|Vitamin D|Should I take vitamin D in winter?|From October to March 20 micrograms a day are fine for adults.
205|Contact lenses|Can I swim with contact lenses?|Better not, because of germs. Day lenses under tight goggles are the least bad way.
245|Vaccination for Kenya|Which vaccinations for Kenya?|Hepatitis A, typhoid and yellow fever. Start eight weeks before, and ask about malaria tablets.
280|Tooth grinding|I grind my teeth at night.|A splint from the dentist protects them. Less screen time before bed and jaw exercises help too.
320|First aid kit|What belongs in a first aid kit at home?|Plasters, compresses, a rescue blanket, tweezers, gloves and a list of emergency numbers.
15|School holidays project|An idea for a project with my daughter in the holidays?|Build a bird box together. The hole for blue tits is 28 millimetres wide.
34|Bedtime stories|A bedtime story about a brave snail, please.|Once there was a snail called Pim who carried a lantern on his shell and showed the ants the way home.
59|Times tables|My son cannot remember the seven times table.|Start from the square, 7 times 7 is 49, and go up and down in sevens from there.
86|Pocket money|How much pocket money for a child of nine?|About 2.50 a week, always on the same day, and no conditions.
118|Science fair|A science fair idea for a twelve year old?|Which bridge of paper carries most? Measure it with coins and draw a chart.
150|Screen time|How much screen time is all right at six?|Half an hour a day at most, together with you, and none before bed.
190|Learning the recorder|Which instrument first, recorder or piano?|The one they ask for. A recorder costs 25 euros and shows whether practice sticks.
225|Swimming lessons|When should children learn to swim?|From five on. A course of ten lessons and then every week with you.
255|Lego sorting|How do I sort ten kilos of bricks?|By shape rather than colour, in flat boxes. Small parts go in a screw case.
315|Treasure hunt|A treasure hunt for eight children in the park?|Six stations with riddles, each clue under a painted stone. The last one leads to the ice cream van.
16|Job interview|How do I answer the question about my weaknesses?|Name a real one and what you do about it: you say yes too quickly, so now you ask for a day.
40|Salary negotiation|What should I ask for when I move to the new team?|Open with 68,000 and settle no lower than 63,500. Bring the figures of the last launch.
65|Difficult colleague|A colleague interrupts me in every meeting.|Say once, calmly: I would like to finish. Then speak with him alone.
89|Quarterly report|Shorten the summary of the quarterly report.|Sales rose by four percent, costs by two. The new depot opens in May. Risks: steel prices.
112|Meeting too long|Our weekly meeting takes 90 minutes.|Send the figures before, decide only three things, and end after 40.
145|Out of office|Write a friendly out of office note.|I am away until 9 August and do not read mail. Tomas Berg helps you with anything urgent.
178|Reference letter|How do I write a reference for an intern?|What she did, how well, one example with a number, and that you would take her again.
208|Slides for the board|How many slides for a talk of ten minutes?|Five: the problem, two choices, the cost, and what you ask them to decide.
248|Remote team rules|What rules help a team that works from home?|Hours when all can be reached, written decisions, and one day together every month.
305|Name for the newsletter|A name for our customer newsletter?|The Workbench. It says what is inside and nobody in the trade uses it.
370|Shift plan|A fair shift plan for seven people?|Weeks of early, late and free turn by one person each Monday. Nobody has two late weekends in a row.
18|Book club choice|What should our book club read in January?|The Leopard by Lampedusa. It is short, and there is a lot to argue about.
43|Films about chess|Which films about chess are good?|Searching for Bobby Fischer, and Queen of Katwe. The first is quieter.
66|Learning Italian|How do I start with Italian?|Twenty minutes a day: ten of listening, ten of speaking. The past tense can wait for a month.
91|Watercolour paper|Which paper for watercolours?|Cotton, 300 grams, cold pressed. Tape it down on all four sides.
124|Guitar strings|Which strings are kind to beginners' fingers?|Extra light bronze, 10 to 47. Change them every three months.
152|Photo of the milky way|How do I photograph the Milky Way?|A wide lens at f/2.8, 15 seconds, ISO 3200, far from any town at new moon.
185|Knitting a scarf|How many stitches for a scarf?|About 40 with needles of 5 millimetres. Begin and end each row with the same edge stitch.
218|Chess opening|An easy opening for White?|The London System. The same moves work against nearly everything.
258|Crossword clue|Seven letters: a river through Dresden and Hamburg?|The Elbe has four letters, so the clue must mean something else. What are the crossing letters?
298|Poem for grandmother|A short poem for my grandmother's eightieth birthday?|Eighty summers in your hands, flour and earth and thread, and every door you opened wide has light in it instead.
340|Board games for two|A board game for two people?|Patchwork if you want half an hour, 7 Wonders Duel if you want an evening.
380|Vinyl cleaning|How do I clean old records?|Distilled water with a drop of soap, a soft brush along the grooves, and let them dry upright.
10|Kitten will not eat|Our new kitten has not eaten since yesterday.|Warm the wet food a little and leave her alone with it. After 24 hours without food, call the vet.
45|Dog pulls on the lead|How do I teach our dog to walk without pulling?|Stop each time the lead goes tight and go on when it hangs loose. Ten minutes twice a day.
77|Aquarium algae|Green algae cover the glass of the aquarium.|Too much light. Six hours a day are enough, and change a third of the water weekly.
109|Bird feeder|What do I put in the bird feeder?|Sunflower seeds and oats in fat. No bread and nothing with salt.
146|Hamster cage|How large must a hamster cage be?|At least one metre by half a metre, with 30 centimetres of bedding to dig in.
193|Cat and the new sofa|The cat scratches the new sofa.|Put a post right beside it, rub it with catnip, and cover the corner for two weeks.
233|Tick on the dog|I found a tick on the dog.|Pull it out straight with tweezers close to the skin and note the date.
273|Rabbit in summer|How do rabbits cope with heat?|Shade, fresh water and a tile from the freezer to lie on. Above 30 degrees bring them inside.
23|Bicycle chain|How often should I oil the bicycle chain?|Every 200 kilometres or after rain. Wipe off what is too much, or it collects dirt.
47|Flat tyre|How do I mend a flat bicycle tyre?|Take the wheel out, find the hole in water, roughen it, glue it, wait five minutes, press the patch on.
72|Engine light|The yellow engine light came on.|You can drive on gently. The code P0420 points to the catalytic converter; have it read out before buying anything.
99|Electric car range|How far does an electric car go in winter?|About a quarter less than in summer. Warm it up while it is still plugged in.
127|Parking permit|How do I get a resident's parking permit?|At the town hall with your registration and the car papers. It costs 30 euros a year.
168|Brake pads|When do brake pads need changing?|Below three millimetres. Yours had four in June, so look again in the autumn.
200|Used car check|What should I look at in a used car?|Rust under the doors, the service book, a cold start and the tyres. Take someone with you.
243|Roof box|Which roof box for a family of four?|400 litres and no longer than the roof. Do not drive faster than 130 with it.
325|Scooter licence|May I ride a scooter with a car licence?|Up to 50 cubic centimetres yes. For 125 you need five years of practice and nine lessons.
8|Snow in the city|Will the snow stay on the ground in town?|Rarely more than a day, because the streets hold warmth. It lies longer in the parks.
50|Lightning|Why do I see lightning before I hear it?|Light arrives at once, sound needs three seconds for each kilometre.
74|Tides|Why are there two high tides a day?|The moon pulls on the near side more than on the earth itself, and more on the earth than on the far side.
105|Bees and wasps|What is the difference between bees and wasps?|Bees are furry and gather pollen; wasps are smooth, hunt insects and come to your cake.
141|Black holes|What happens if you fall into a black hole?|From outside you seem to freeze at the edge. You yourself notice little until the tides pull you apart.
183|Leap years|Why was 1900 no leap year?|Full centuries count only when 400 divides them. So 2000 was one and 2100 will not be.
223|Roman roads|How did the Romans build roads so straight?|They sighted along poles with the groma and went over hills rather than around them.
263|Coffee and history|When did coffee come to Europe?|Through Venice around 1600. The first coffee house in Vienna opened in 1685.
303|Volcano names|Why are volcanoes called volcanoes?|After Vulcano, an island north of Sicily, where the god of fire had his forge.
355|Deep sea fish|How do fish live in the deep sea?|Many make their own light. Their bodies are soft and hold no air that could be crushed.
4|Birthday present for Lena|An idea for Lena's birthday? She likes ceramics.|A weekend course at the pottery in the old brewery. It costs 95 euros and she can take a friend.
6|Christmas cards|A short text for our Christmas cards?|Thank you for the walks, the soup and the patience. Come by in January, the kettle is on.
21|Wedding speech|Help me with a speech for my brother's wedding.|Begin with the tent that blew away in Denmark, then how he met Aylin, and end with one wish.
51|Hall for the anniversary|Where can we celebrate with sixty guests?|The boat house takes 70 and costs 450 for the evening. The parish hall is cheaper but closes at eleven.
78|Choir programme|Which songs for the spring concert of the choir?|Begin with something everyone knows, put the hard Bruckner motet third, and end with the gospel.
108|Moving house list|What must I do six weeks before I move?|Order the van, give notice for electricity, collect boxes, and register the new address with the post.
138|House warming|What do I offer at a house warming?|Bread, cheese, a big pot of chilli and cold beer in the bath tub.
160|Neighbourhood party|How do we close the street for a party?|Apply to the council eight weeks before, and tell the fire service. Two signs cost 40 euros to hire.
213|Flea market|How do I price things at a flea market?|A third of the new price for what is good, everything else one or two euros.
253|Clothes swap|How does a clothes swap work?|Everyone brings up to ten pieces, washed. What is left goes to the shelter.
26|Heizung im Gartenhaus|Welche Heizungen eignen sich für ein kleines Gartenhaus?|Ein Infrarotstrahler mit 600 Watt genügt. Wir haben uns für das Modell mit Thermostat entschieden.
64|Kündigung Zeitung|Wie kündige ich mein Zeitungsabonnement?|Schriftlich mit sechs Wochen Frist zum Quartalsende. Die Kundennummer steht auf der Rechnung.
97|Rezept Apfelkuchen|Hast du ein Rezept für Apfelkuchen vom Blech?|Hefeteig, zwei Kilo Boskop, Streusel aus Butter, Mehl und Zucker, 35 Minuten bei 180 Grad.
123|Fahrradversicherung|Lohnt sich eine Versicherung für mein Fahrrad?|Bei einem Wert über 1.500 Euro ja. Achte darauf, dass Diebstahl auch nachts gedeckt ist.
55|Cours de poterie|Où puis-je suivre un cours de poterie près de Lyon ?|Un atelier à Villeurbanne propose six séances le samedi pour 180 euros, terre et cuisson comprises.
110|Recette de quiche|Comment éviter une pâte à quiche détrempée ?|Fais cuire la pâte à blanc pendant douze minutes avant de verser la garniture.
83|Receta de gazpacho|¿Cómo hago un gazpacho para ocho personas?|Dos kilos de tomates maduros, pepino, pimiento, ajo y aceite de oliva. Déjalo cuatro horas en la nevera.
113|Permiso de obra|¿Necesito permiso para cambiar las ventanas?|Solo una comunicación al ayuntamiento, salvo que el edificio esté protegido.
2|Shopping for the week|A shopping list for four dinners?|Chickpeas, spinach, feta, pasta, courgettes, eggs, rice and a chicken.
3|Curtain length|How long should curtains be?|One centimetre above the floor. Measure at three places, since old floors slope.
5|Ladder safety|How steep should a ladder stand?|One metre out for every four up. Tie it at the top.
7|Meter reading|Where do I send the reading of the gas meter?|To the supplier by 31 December, with the number of the meter and a photo.
1|Parcel for Oslo|How long does a parcel to Oslo take?|Four to six working days. Norway wants a customs form with the value.
24|Advent calendar|What do I put into 24 little bags?|Tea, a riddle, stickers, a coin for the fair, and one long letter on the last day.
28|Violin rental|Is it better to rent a violin or to buy one?|Rent as long as the child grows: 18 euros a month, and the size is changed for free.
30|Heat pump offer|The offer for a heat pump is 31,000 euros. Is that fair?|It is in the usual range. Ask for the noise at night and for the yearly figure they guarantee.
32|Attic conversion|What does it cost to convert the attic?|Reckon with 1,300 a square metre, more with a dormer. The stairs need a permit.
39|Allotment waiting list|How long is the waiting list for an allotment?|Four years in the north of the town and about eighteen months by the railway.
42|Cheese board|Which cheeses for a cheese board?|One hard, one soft, one blue and one from a goat. 80 grams a person after a meal.
60|Fence paint|Which paint for the garden fence?|A breathing wood stain, two coats on dry wood, not in the full sun.
68|Beekeeping course|How do I become a beekeeper?|Take the winter course of the local club, then share a hive for the first summer.
70|Solar panels on the shed|Do solar panels on a shed roof make sense?|Two panels of 420 watts face south there and pay for themselves in about five years.
75|Letter of complaint to the airline|Our flight was seven hours late. What do we get?|Each of you 400 euros for a flight of 1,900 kilometres. Send the claim with the boarding passes.
81|Ironing linen|How do I iron a linen shirt?|While it is still damp, on the inside first, with steam and the highest setting.`;

export const pastChats = written.trim().split("\n").map((line) => {
  const [days = "", title = "", ...said] = line.split("|");
  return { title, at: new Date(askedOn.getTime() - Number(days) * 86_400_000).toISOString(), said };
});

/** What the assistant would search for, and the title of the chat that is meant. */
export const pastQuestions: { query: string; title: string; about: "same words" | "other forms" | "time" | "other language" }[] = [
  { query: "greenhouse heater", title: "Greenhouse heating", about: "same words" },
  { query: "salary new team", title: "Salary negotiation", about: "same words" },
  { query: "sleeper train Hamburg Vienna", title: "Night train to Vienna", about: "same words" },
  { query: "landlord lift repair letter", title: "Letter to the landlord", about: "same words" },
  { query: "kitchen tap cartridge", title: "Dripping tap", about: "same words" },
  { query: "docker disk space", title: "Docker disk full", about: "same words" },
  { query: "brother wedding speech", title: "Wedding speech", about: "same words" },
  { query: "ferritin iron", title: "Blood test values", about: "same words" },
  { query: "book for the reading club", title: "Book club choice", about: "same words" },
  { query: "flight delay compensation airline", title: "Letter of complaint to the airline", about: "same words" },
  { query: "pruned apple trees", title: "Pruning the apple tree", about: "other forms" },
  { query: "sharpen kitchen knives", title: "Knife sharpening", about: "other forms" },
  { query: "insulating the loft", title: "Loft insulation", about: "other forms" },
  { query: "photographing milky way", title: "Photo of the milky way", about: "other forms" },
  { query: "vaccinated Kenya trip", title: "Vaccination for Kenya", about: "other forms" },
  { query: "present for birthday last week", title: "Birthday present for Lena", about: "time" },
  { query: "heating 2026-11", title: "Greenhouse heating", about: "time" },
  { query: "what we said about parcels yesterday", title: "Parcel for Oslo", about: "time" },
  { query: "Heizung Gartenhaus", title: "Heizung im Gartenhaus", about: "other language" },
  { query: "poterie Lyon", title: "Cours de poterie", about: "other language" },
];

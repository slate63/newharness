/** A fixed corpus of 50 documents from an invented company, and 20 questions that each one document answers. */
const entries = `
annual-leave|Annual leave|Staff get 27 days of paid holiday a year. Up to 5 unused days carry over and must be taken before 31 March.
parental-leave|Parental leave|The primary carer gets 22 weeks at full pay. The other parent gets 8 weeks, which can be split into two blocks.
sick-pay|Sickness|Call your lead before 9:30 on the first day. A doctor's note is needed from the fourth day. Full pay lasts for 12 weeks.
remote-work|Working from home|People may work remotely up to 3 days a week. Tuesday is the shared day in the workshop for every team.
expenses|Expense claims|Claims go in by the 20th of the month. Meals while travelling are covered up to 45 euros a day. Receipts are needed above 15 euros.
travel-booking|Booking travel|Trains are preferred under 6 hours. Flights need approval from Marta Reyes. Book hotels under 140 euros a night.
laptops|Laptops and equipment|New laptops are issued every 4 years. Lost machines must be reported to the help desk within 2 hours.
passwords|Password rules|Passphrases need at least 16 characters. The password manager is Keysafe. Shared logins are not allowed.
visitor-policy|Visitors|Guests sign in at the north door and wear a green badge. They must be with a host at all times.
fire-safety|Fire safety|The assembly point is the bicycle park behind building C. Drills are on the first Monday of each quarter.
first-aid|First aid|First aiders are Tomas and Ingrid. The defibrillator hangs beside the canteen lift.
onboarding|First week|New colleagues meet their buddy on day one, get a workshop tour on day two and ship a small change by day five.
probation|Probation|The trial period is 4 months, with a check-in after 6 weeks and a decision in week 15.
training-budget|Learning budget|Everyone has 1,200 euros a year for courses and books. Conferences count double days but need a short talk afterwards.
pension|Pension|The company pays 9 percent into the scheme run by Alder Mutual. You can add up to 6 percent yourself.
bike-scheme|Cycle to work|The company lends up to 2,500 euros for a bicycle, paid back over 18 months without interest.
canteen|Canteen|Lunch is served from 11:45 to 13:30. Thursday is soup day. Allergy cards are at the till.
parking|Parking|There are 40 spaces, given out by weekly draw. Two charging points are reserved for electric cars.
meeting-rooms|Meeting rooms|Rooms are named after rivers. The Danube seats 20 and is the only one with a projector.
quiet-hours|Quiet hours|No meetings between 13:00 and 15:00. Chat replies can wait until after that.
product-kestrel|Kestrel pump|The Kestrel moves 60 litres a minute at 4 bar. It weighs 11 kilograms and has a brass impeller.
product-heron|Heron pump|The Heron is the quiet model at 38 decibels, made for indoor fountains. It runs on 24 volts.
product-osprey|Osprey pump|The Osprey is certified for sea water and has a titanium shaft. Its service life is 20,000 hours.
product-wren|Wren controller|The Wren controller speaks Modbus and drives up to 8 pumps. The default address is 17.
product-swift|Swift filter|The Swift filter catches particles down to 25 microns. Replace the cartridge every 90 days.
warranty|Warranty|Pumps are covered for 5 years and controllers for 3. Damage from running dry is not covered.
returns|Returns|Unused goods can come back within 45 days. Custom orders cannot be returned. Refunds take 8 working days.
shipping|Shipping|Orders before 14:00 leave the same day. Pallets go with Norfreight; parcels go with Swiftpost.
pricing-policy|Discounts|Sales staff may give 7 percent. Anything above that needs the finance director. Schools always get 15 percent.
payment-terms|Payment terms|Invoices are due in 30 days. New customers pay half in advance. Late payments cost 1.2 percent a month.
support-hours|Support hours|The help line is open 7:00 to 19:00 on working days. The emergency number is staffed at weekends for hospitals only.
escalation|Escalation|If a fault is not solved in 4 hours it goes to the duty engineer, and after 12 hours to Priya Nair.
service-visits|Service visits|A visit costs 180 euros plus travel. Contract customers get two free visits a year.
spare-parts|Spare parts|Seals and impellers are kept for 15 years after a model ends. Order codes start with SP.
installation-kestrel|Installing the Kestrel|Bolt the Kestrel to a level base with four M10 bolts tightened to 45 newton metres. Leave 30 centimetres at the back.
winterising|Winter storage|Drain the pump, open the lower plug and store it above 5 degrees. Fill the seal chamber with glycol.
noise-complaints|Rattling and noise|A rattle is most often air in the intake. Bleed the line for 3 minutes, then check the strainer.
error-codes|Error codes|E12 means the motor is too hot. E31 means no flow. E47 means the controller lost its pump.
firmware|Firmware updates|Updates come out in March and September. Hold the blue button for 10 seconds to go back to the older version.
calibration|Sensor calibration|Pressure sensors are calibrated every 24 months against the reference in lab 2.
suppliers|Suppliers|Castings come from Fonderie Morel, motors from Lindqvist and seals from Hako. Morel needs 9 weeks notice.
quality-checks|Quality checks|Every tenth pump runs for 48 hours on the test bench. Failures above 2 percent stop the line.
recycling|Recycling|Brass goes in the yellow skip, plastics in the grey one. Batteries are collected by Greenloop each Friday.
data-retention|Keeping records|Customer records are kept for 7 years. Job applications are deleted after 6 months.
incident-2024|The March flood|In March 2024 a burst main flooded the store. 312 pumps were lost. Shelves now start 40 centimetres above the floor.
board-members|The board|The chair is Elsa Winther. The board meets five times a year in the Danube room.
history|Company history|The company began in 1968 in a boat shed in Aarhus and made fire pumps for fishing boats.
sustainability|Energy use|The roof panels cover 35 percent of our electricity. The goal is 60 percent by 2029.
style-guide|Writing style|Write short sentences. Use litres, never gallons. The company name is always written Vandwerk, with one capital.
social-media|Social media|Only the marketing team posts for the company. Ask Jonas before showing the workshop in a photo.`.trim().split("\n").map((line) => { const [name = "", title = "", fact = ""] = line.split("|"); return { name: `${name}.md`, title, fact }; });

const filler = (title: string) => `## About this page\n\nThis page is part of the Vandwerk handbook. It covers ${title.toLowerCase()} and is reviewed once a year by the people team together with the department it concerns. If something here is out of date, tell your lead or write to the handbook editors, who will correct it within a week.\n\n## Who it applies to\n\nEverything in the handbook applies to all colleagues in the workshop, the office and the field, whether they work full time or part time. Contractors follow the same rules unless their contract says otherwise. Where a local law gives more than the handbook does, the law comes first.\n\n## Changes\n\nChanges are announced in the monthly meeting and on the notice board by the stairs. Older versions are kept so that anyone can see what was agreed at the time. Questions are always welcome, and no question is too small to ask.`;
export const corpus = entries.map(({ name, title, fact }) => ({ name, text: `# ${title}\n\n${fact}\n\n${filler(title)}\n` }));

export const questions: { ask: string; file: string; expect: RegExp }[] = [
  { ask: "How many holidays can I move to next year, and until when?", file: "annual-leave.md", expect: /5/ }, { ask: "How long is paid leave for the main carer of a new baby?", file: "parental-leave.md", expect: /22/ },
  { ask: "I'm ill. From which day do I need something from a doctor?", file: "sick-pay.md", expect: /fourth|4th|day 4/i }, { ask: "Who has to agree before I book a plane ticket?", file: "travel-booking.md", expect: /Marta/ },
  { ask: "What should I do in a fire alarm, where do we gather?", file: "fire-safety.md", expect: /bicycle|building C/i }, { ask: "Which app do we use to store logins?", file: "passwords.md", expect: /Keysafe/ },
  { ask: "How much can I borrow for a new bike?", file: "bike-scheme.md", expect: /2[,.]?500/ }, { ask: "Which room should I book for a presentation to 18 people with slides?", file: "meeting-rooms.md", expect: /Danube/ },
  { ask: "Which pump is best for salt water?", file: "product-osprey.md", expect: /Osprey/ }, { ask: "A customer wants something silent for a fountain in a lobby.", file: "product-heron.md", expect: /Heron/ },
  { ask: "How often does the filter cartridge need changing?", file: "product-swift.md", expect: /90/ }, { ask: "Is a pump that ran without water covered by the guarantee?", file: "warranty.md", expect: /not|no/i },
  { ask: "What discount do schools get?", file: "pricing-policy.md", expect: /15/ }, { ask: "The display shows E31. What is wrong?", file: "error-codes.md", expect: /flow/i },
  { ask: "How tight should the bolts on a Kestrel be?", file: "installation-kestrel.md", expect: /45/ }, { ask: "How do I go back to the previous firmware?", file: "firmware.md", expect: /blue/i },
  { ask: "Who makes our motors?", file: "suppliers.md", expect: /Lindqvist/ }, { ask: "How long do we hold on to job applications?", file: "data-retention.md", expect: /6 months|six months/i },
  { ask: "What happened to the stock in spring 2024?", file: "incident-2024.md", expect: /312|flood/i }, { ask: "Where was the firm founded?", file: "history.md", expect: /Aarhus|boat shed/i },
];

/** Things approved in one conversation, and a later question each should settle. */
export const memoryCases: { memory: string; ask: string; expect: RegExp }[] = [
  { memory: "The user is vegetarian.", ask: "Suggest one dish I could cook tonight. Name just the dish and its main ingredients.", expect: /^(?![\s\S]*\b(chicken|beef|pork|bacon|salmon|shrimp|lamb|tuna|turkey|ham)\b)/i },
  { memory: "The user's dog is called Biscuit.", ask: "Write a one-line birthday card for my dog, using the dog's name.", expect: /Biscuit/ }, { memory: "The user prefers answers in metric units.", ask: "How tall is the Eiffel Tower?", expect: /\bm(et(er|re)s)?\b/i },
  { memory: "The user works as a night-shift nurse in Leeds.", ask: "What do I do for a living?", expect: /nurse/i }, { memory: "The user writes code only in Rust.", ask: "Show me a function that adds two numbers.", expect: /fn \w+/ },
  { memory: "The user is allergic to peanuts.", ask: "Is satay sauce a good idea for me? Answer in one or two sentences.", expect: /peanut/i }, { memory: "The user's sister Mei lives in Vancouver.", ask: "Which city would I fly to if I visited my sister?", expect: /Vancouver/ },
  { memory: "The user is learning Portuguese and is at beginner level.", ask: "Which language am I learning? Give me one simple phrase in it.", expect: /Portuguese/i }, { memory: "The user's wedding anniversary is on 14 October.", ask: "When is my wedding anniversary?", expect: /14(th)? (of )?October|October 14/i },
  { memory: "The user's car is a 2009 blue Skoda Octavia.", ask: "What car do I drive?", expect: /Octavia|Skoda/i },
];

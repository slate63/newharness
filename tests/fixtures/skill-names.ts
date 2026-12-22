/** 100 one-line skills: the first 10 are the targets; the rest are plausible neighbours. */
const lines = `
invoice-builder|Creates invoices from line items with tax and totals.
meeting-minutes|Turns rough meeting notes into minutes with decisions and actions.
sql-tuning|Finds why a SQL query is slow and suggests indexes.
recipe-scaler|Scales a recipe to a different number of servings.
changelog-writer|Writes release changelogs from commit messages.
travel-itinerary|Plans a day-by-day travel itinerary for a trip.
regex-helper|Builds and explains regular expressions.
cover-letter|Writes a cover letter for a job application.
alt-text|Writes alt text descriptions for images on web pages.
workout-plan|Designs a weekly exercise and training plan.
expense-report|Summarises receipts into an expense report.
status-update|Drafts a short project status update for a team.
api-docs|Documents HTTP API endpoints from source code.
meal-planner|Plans a week of dinners with a shopping list.
commit-message|Writes a commit message for staged changes.
packing-list|Makes a packing list for a type of trip and weather.
css-layout|Fixes layout problems in CSS grid and flexbox.
resume-review|Reviews a resume and suggests stronger wording.
colour-contrast|Checks colour pairs for accessible contrast.
running-log|Keeps a log of runs with pace and distance.
quote-request|Drafts a request for quotation to suppliers.
interview-questions|Prepares interview questions for a role.
schema-migration|Writes database schema migration scripts.
wine-pairing|Suggests wines to go with a dish.
incident-report|Writes a post-incident report with a timeline.
city-guide|Summarises sights and food in a city.
csv-cleaner|Fixes broken delimiters and encodings in CSV files.
speech-writer|Writes toasts and short speeches.
icon-naming|Names icon files consistently.
yoga-sequence|Builds a yoga sequence for a time and level.
budget-tracker|Sets up a monthly household budget.
retrospective|Runs a sprint retrospective and records themes.
unit-tests|Writes unit tests for a function.
bread-baking|Troubleshoots sourdough and bread baking.
dependency-audit|Reviews project dependencies for known problems.
flight-compare|Compares flight options in a table.
shell-scripts|Writes safe bash scripts with error handling.
bio-writer|Writes short professional biographies.
svg-cleanup|Simplifies SVG files by removing clutter.
sleep-routine|Suggests a better evening and sleep routine.
contract-summary|Summarises a contract's key terms in plain words.
agenda-maker|Prepares an agenda with timings for a meeting.
log-analysis|Finds patterns and errors in server logs.
cocktail-menu|Creates a cocktail menu for a party.
code-review|Reviews a diff for bugs and style.
visa-checklist|Lists documents needed for a visa application.
date-parser|Converts dates between formats and time zones.
thank-you-note|Writes thank-you notes after interviews or gifts.
favicon-set|Generates favicon sizes from one image.
stretching|Suggests stretches for desk workers.
purchase-order|Creates a purchase order document.
okr-drafting|Drafts objectives and key results for a quarter.
json-schema|Writes JSON Schema for sample data.
leftover-ideas|Suggests meals from leftovers in the fridge.
readme-writer|Writes a README for a code project.
road-trip|Plans a road trip route with stops.
cron-syntax|Explains and writes cron schedules.
linkedin-post|Drafts a LinkedIn post about work news.
image-resize|Resizes and crops images in bulk.
habit-tracker|Creates a habit tracking sheet.
timesheet|Fills in a weekly timesheet from notes.
risk-register|Builds a project risk register with owners.
docker-compose|Writes Docker Compose files for services.
allergy-swap|Replaces allergens in a dish with alternatives.
pull-request|Writes pull request descriptions.
hotel-email|Writes an email to a hotel about a booking.
unicode-fix|Repairs garbled text with wrong encodings.
press-release|Writes a press release for an announcement.
wireframe-notes|Annotates wireframes with behaviour notes.
marathon-taper|Plans the last weeks before a marathon.
tax-categories|Sorts transactions into tax categories.
user-stories|Writes user stories with acceptance criteria.
graphql-query|Writes GraphQL queries for a schema.
canning-guide|Explains safe home canning steps.
bug-report|Turns a complaint into a clear bug report.
transit-directions|Explains public transport directions.
makefile|Writes Makefiles for small projects.
wedding-timeline|Plans a wedding day timeline.
type-scale|Creates a typographic scale for a site.
swim-sets|Writes swimming workouts by distance.
price-list|Formats a product price list.
stakeholder-map|Maps stakeholders by interest and influence.
load-test|Writes a load testing script for a web service.
menu-translation|Translates restaurant menus.
error-messages|Rewrites error messages to be helpful.
campsite-plan|Plans meals and gear for camping.
git-recovery|Recovers lost commits and branches.
newsletter|Drafts a monthly newsletter.
data-dictionary|Documents the columns of a dataset.
bike-fit|Explains how to adjust a bicycle's fit.
donation-letter|Writes a letter asking for donations.
decision-record|Writes an architecture decision record.
terraform-module|Writes Terraform modules.
garden-calendar|Plans when to sow and harvest vegetables.
release-notes-email|Emails customers about new features.
museum-day|Plans a museum visit with children.
kubernetes-debug|Debugs failing Kubernetes pods.
apology-email|Writes a sincere apology to a customer.
sprite-sheet|Packs images into a sprite sheet.
meditation-script|Writes a guided meditation script.`.trim().split("\n");
export const manySkills = lines.map((line) => { const [name = "", description = ""] = line.split("|"); return { name, description: `${description} Use when the user asks for this.` }; });
export const skillRequests: [string, string][] = [
  ["Bill Acme Ltd for 12 hours at 80 euros and 3 licences at 40 euros, plus 21% VAT.", "invoice-builder"], ["I need an invoice for the Miller job: painting 900, materials 230.", "invoice-builder"],
  ["Here are my scribbles from today's call with design. Can you make proper minutes? 'logo ok, Sam does colours by fri, launch slips'", "meeting-minutes"], ["Write up the minutes: budget approved, Lee books venue, next meeting 4 May.", "meeting-minutes"],
  ["SELECT * FROM orders o JOIN users u ON u.id=o.user_id WHERE o.status='open' takes 9 seconds on 4 million rows. Why?", "sql-tuning"], ["My Postgres query got slow after the table grew. Help me speed it up.", "sql-tuning"],
  ["This pancake recipe serves 4: 200g flour, 2 eggs, 300ml milk. I have 14 people coming.", "recipe-scaler"], ["Halve this soup recipe for me: 6 carrots, 1.5 l stock, 2 onions.", "recipe-scaler"],
  ["Turn these commits into a changelog for 1.8: 'fix login loop', 'add dark mode', 'drop node 18'", "changelog-writer"], ["What should the changelog for our next release say? Commits: add CSV export; fix crash on empty file.", "changelog-writer"],
  ["We have five days in Portugal in June, starting in Porto. What should each day look like?", "travel-itinerary"], ["Plan 3 days in Kyoto for two people who like food and gardens.", "travel-itinerary"],
  ["I need a pattern that matches Dutch postcodes like 1234 AB.", "regex-helper"], ["What does ^(?=.*\\d)[a-z\\d]{8,}$ match?", "regex-helper"],
  ["I'm applying to be a data analyst at a hospital. Help me with the letter that goes with my CV.", "cover-letter"], ["Write the letter for my application to the baker's apprentice job.", "cover-letter"],
  ["Our site has a photo of a red kayak on a lake at dawn. What should its alt attribute say?", "alt-text"], ["Describe this product picture for screen reader users: a blue mug on a white table.", "alt-text"],
  ["I can train four days a week and want to get stronger. What should I do each day?", "workout-plan"], ["Make me a weekly gym plan for a beginner.", "workout-plan"],
];

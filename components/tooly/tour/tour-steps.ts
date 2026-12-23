/**
 * BOUNDARY (Tooly, first-login admin tour): the 29 mandatory scripted steps, as data. Fixed words, no AI, no quiz, no answers.
 * Inputs: none (static). Outputs: ADMIN_TOUR_STEPS, read by tour-plan.ts and admin-tour.tsx.
 * The tour only POINTS. It never clicks, saves, sends, accepts or changes anything, and it never opens a dialog.
 * `target` finds an element already on the page; if it is not there the step is shown centred (nothing is clicked to make it appear).
 * `destination` is the page that must open for this person (role, per-person page access, company menu); if it does not, the step shows
 * `closedText` instead, or is skipped when there is none.
 * Must not change: the step count (29) or order without Rhys, the "points, never clicks" rule, or add em dashes to the words.
 */
export type TourTarget =
  | { kind: "css"; selector: string; phoneSelector?: string }
  | { kind: "text"; tag: "button" | "a" | "h1"; text: string }
  | { kind: "none" };

export type TourStep = {
  n: number;
  id: string;
  /** What Tooly says, plain words. */
  text: string;
  /** The page to be on for this step (the tour moves there; that is navigation, not a click on the app). */
  route: string;
  target: TourTarget;
  /** All 23 are mandatory. Optional steps come after the freeze. */
  mandatory: true;
  /** Page that must open for this person for the step to apply (lib/destinations canOpenDestination). Absent: always applies. */
  destination?: string;
  /** Said instead when `destination` does not open. Absent: the step is skipped. */
  closedText?: string;
};

const css = (selector: string, phoneSelector?: string): TourTarget => ({ kind: "css", selector, phoneSelector });
const button = (text: string): TourTarget => ({ kind: "text", tag: "button", text });
const heading = (text: string): TourTarget => ({ kind: "text", tag: "h1", text });
const NONE: TourTarget = { kind: "none" };

const RAW_ADMIN_STEPS: readonly Omit<TourStep, "n">[] = [
  { id: "hello", route: "/dashboard", target: css('[data-testid="tooly-float"]'), mandatory: true,
    text: "Hi, I am Tooly. I will show you around the app in about ten minutes. I only point at things. I never click anything or change anything for you." },
  { id: "sign-in", route: "/dashboard", target: heading("Dashboard"), mandatory: true,
    text: "This is the first screen after you sign in. You sign in with your own email and password, and only you should know the password. Admins can also protect their sign in with a six digit code from an authenticator app on their phone. You set that up on the Security page." },
  { id: "dashboard", route: "/dashboard", target: css('[data-testid="overview-jump"]'), mandatory: true,
    text: "This is your Dashboard, the home page. It shows what needs you today, then the money, the work, the machines and your team. Tap a name in this bar to jump down to it." },
  { id: "attention", route: "/dashboard", target: css('[data-testid="needs-attention"]'), mandatory: true,
    text: "The Needs Checking card lists the things that need you. Look here first each morning." },
  { id: "menu", route: "/dashboard", target: css("aside", '[aria-label="Open menu"]'), mandatory: true,
    text: "This is the menu. Every page is in here. On a phone, tap the three lines at the top left to open it." },
  { id: "quotes", route: "/quotes", target: css('a[href="/quotes"]'), mandatory: true, destination: "/quotes",
    text: "Quotes. This is where you work out a price for a customer and send it to them.",
    closedText: "Quotes are switched off for you, so I will skip the quotes part." },
  { id: "new-quote", route: "/quotes", target: button("New quote"), mandatory: true, destination: "/quotes",
    text: "To start a quote, press New quote. Pick the customer. Add a line for each thing you sell: what it is, how many, and the price. Check the VAT and the total at the bottom. Then press Save Quote. A saved quote is only a draft. Nothing goes to the customer yet." },
  { id: "view-quote", route: "/quotes", target: css('[aria-label^="View QUO-"]'), mandatory: true, destination: "/quotes",
    text: "To look at a quote, press the eye on its row. You can download it as a PDF. That only makes a file on your computer. It sends nothing." },
  { id: "send-quote", route: "/quotes", target: NONE, mandatory: true, destination: "/quotes",
    text: "To send a quote, open it and press Send to Customer, then confirm. If company email is switched off for you, nothing is sent from Tolra: download the PDF and send it yourself. Where email is on, nothing goes until you click Send. I will not send anything now." },
  { id: "decide-quote", route: "/quotes", target: NONE, mandatory: true, destination: "/quotes",
    text: "When the customer says yes, open the quote and press Mark Accepted. Tolra then makes the order and, if your company has it on, the job. When they say no, press Mark Rejected. You cannot undo either one, so check twice." },
  { id: "jobs", route: "/jobs", target: heading("Job Board"), mandatory: true, destination: "/jobs",
    text: "Jobs. This is the Job Board. Every job is here. Each job shows a status: Not started, Running, Waiting for inspection, or Complete.",
    closedText: "The Job Board is switched off for you, so I will skip the jobs part." },
  { id: "new-job", route: "/jobs", target: button("New job"), mandatory: true, destination: "/jobs",
    text: "To add a job yourself, press New job. Pick the customer, say what the work is, and add the date it is needed. A job moves through Material, Setup, Machining and Inspection." },
  { id: "job-buttons", route: "/jobs", target: css('[data-job-id], [data-testid="empty-hint"]'), mandatory: true, destination: "/jobs",
    text: "Each job has buttons. Start begins the work. Finish says the work is done. Inspected records the check. Reopen undoes a finish. Print gives the job sheet. Worksheet opens all the details." },
  { id: "job-filters", route: "/jobs", target: NONE, mandatory: true, destination: "/jobs",
    text: "Use the filters above the jobs to find one fast: Show, Due and Stage. Late means the job is past the date it was needed." },
  { id: "inspection", route: "/jobs", target: NONE, mandatory: true, destination: "/jobs",
    text: "Inspected records the check. Only people on the authorised inspectors list can do it. Choose Pass or Fail, say what you checked and what you measured. Only an admin can record a Concession. A Pass makes the job Complete. A Fail sends it back to Running. If you finished the job yourself, ask someone else to inspect it." },
  { id: "release-early", route: "/jobs", target: NONE, mandatory: true, destination: "/jobs",
    text: "Release early is for admins. It lets an invoice go ahead before the check is done, and it needs a written reason that is recorded. It does not count as an inspection. The job still shows as waiting until someone inspects it." },
  { id: "schedule", route: "/schedule", target: heading("Machine Schedule"), mandatory: true, destination: "/schedule",
    text: "The Machine Schedule shows when each machine is free. Press New booking to put a job on a machine.",
    closedText: "The Machine Schedule is switched off for you, so I will skip it." },
  { id: "delivery-notes", route: "/delivery-notes", target: heading("Delivery Notes"), mandatory: true, destination: "/delivery-notes",
    text: "Delivery Notes. A delivery note goes with finished work. Create one from the order, press Despatch when it leaves, and mark it signed when the customer has signed. Despatching also queues a draft invoice.",
    closedText: "Delivery Notes are switched off for you, so I will skip them." },
  { id: "invoices", route: "/invoices", target: heading("Invoicing"), mandatory: true, destination: "/invoices",
    text: "Invoicing. A draft invoice has no number and is not owed yet. Press Issue Invoice to give it the next number. The job must have passed inspection or been released early with a reason. You can download the PDF. That makes a file only and sends nothing.",
    closedText: "Invoicing is switched off for you, so I will skip it." },
  { id: "payments", route: "/invoices", target: NONE, mandatory: true, destination: "/invoices",
    text: "When a customer pays, open the invoice and record the payment: the amount, the date and how they paid. A part payment shows Part paid and what is still due. When the balance is paid it shows Paid." },
  { id: "main-buttons", route: "/dashboard", target: css('[data-testid="global-search-input"]'), mandatory: true,
    text: "Here is what the main buttons do. The big button at the top right of a page makes something new. The eye opens a record. The three lines open the menu. The magnifier searches. The bell shows emails waiting for your OK. Log out ends your day safely." },
  { id: "settings", route: "/settings", target: heading("Settings"), mandatory: true, destination: "/settings",
    text: "Settings. Most features are off until you switch them on here. Nothing I show you changes by itself." },
  { id: "menu-sections", route: "/settings", target: css('[role="switch"][aria-label="Show Quotes"]'), mandatory: true, destination: "/settings",
    text: "Menu Sections. Each switch shows or hides one page in the menu for everyone in your company." },
  { id: "quote-to-job", route: "/settings", target: css('[role="switch"][aria-label="Make the job automatically"]'), mandatory: true, destination: "/settings",
    text: "Quote to job. When this is on, accepting a quote makes the job for you. Customer sign-off is a different switch, and it is off until you want it." },
  { id: "job-reports", route: "/settings", target: css('[role="switch"][aria-label="Reports page"]'), mandatory: true, destination: "/settings",
    text: "Job reports. Three switches, all off until you turn them on: planned against actual machine time, the NCR register, and the Reports page." },
  { id: "company-details", route: "/settings", target: css('[data-testid="company-details-form"]'), mandatory: true, destination: "/settings",
    text: "Also in Settings: your company details, logo and colours, working hours, and email templates. The setup list on this page helps you check each one." },
  { id: "people", route: "/admin/users", target: button("New user"), mandatory: true, destination: "/admin/users",
    text: "People live in User Management. Add someone, give them a role, and choose which pages they can see. Integrations is where Xero, email and AI are connected. Each one stays off until you turn it on." },
  { id: "security", route: "/admin/compliance", target: NONE, mandatory: true, destination: "/admin/compliance",
    text: "Security. This page shows who did what and when, with a code on each entry so changes cannot be hidden. It is also where admins set up two step sign in. Look here if something does not look right.",
    closedText: "The Security page is switched off for you, so I will skip it." },
  { id: "done", route: "/dashboard", target: css('[data-testid="tooly-float"]'), mandatory: true,
    text: "That is the tour. Tap my face any time. You can hide me with the Hide button. Well done." },
];

export const ADMIN_TOUR_STEPS: readonly TourStep[] = RAW_ADMIN_STEPS.map((step, i) => ({ ...step, n: i + 1 }));

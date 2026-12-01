export const en = {
  skip: "Skip to content",
  brandHome: "Casthop home",
  navMain: "Main",
  navDocs: "Docs",
  navPricing: "Pricing",
  navGithub: "GitHub",
  navGetStarted: "Get started",
  navMenu: "Menu",
  language: "Language",

  metaTitle: "Casthop — open-source browser live studio",
  metaDescription:
    "Open-source browser live studio. Guests join from a link, up to six on stage, and the composite goes live to several RTMP destinations with a recording kept.",

  heroEyebrow: "Open source · AGPL-3.0",
  heroTitle: "Go live from a browser tab, everywhere at once.",
  heroLede:
    "Casthop is a live studio you run yourself. Bring guests in from a link, put up to six on stage, and send one composite to YouTube, LinkedIn and X.",
  heroRepo: "Open the repo",
  heroDocs: "Read the docs",
  heroWaitlist: "Hosted version: join the waitlist",
  heroAlt:
    "The Casthop host studio before going live: a dark booth, a two-person stage with camera previews, and a white Go live button.",

  featuresTitle: "What it does today",
  feature1Title: "One encode, several destinations.",
  feature1Body:
    "Casthop sends the composite to YouTube, LinkedIn and X over RTMP at the same time. LiveKit Egress transcodes once and fans out to every URL, and a recording is kept alongside.",
  feature1Link: "How destinations work",
  feature2Title: "Guests join from a link.",
  feature2Body:
    "Send the guest link. No account, no install. Guests wait backstage until you bring them on, and up to six people can be on stage together. Hosting itself needs a signed-in account.",
  feature2Link: "Guests",
  feature3Title: "Background blur, in the browser.",
  feature3Body:
    "Camera blur runs on the device using MediaPipe's Selfie Segmenter. The model loads only when blur is on, and it is served from your own origin, not a CDN.",
  feature3Link: "Architecture",
  feature4Title: "Streams recover on their own.",
  feature4Body:
    "If Egress or a stream drops, the studio retries with backoff. Each destination row shows its own RTMP status, so you can see which one is down.",
  feature4Link: "Per-destination status",

  ossEyebrow: "Self-host",
  ossTitle: "You run the media plane.",
  ossP1:
    "LiveKit, Egress, Redis and an RTMP edge run in Docker on your machine or server. The control plane is a Cloudflare Worker with Durable Objects and D1. Stream keys stay in Durable Object storage and are never returned to guests.",
  ossP2:
    "The server is licensed AGPL-3.0-only, so hosted forks must share their changes. This is a working prototype: prove the core, measure it, then polish. Expect rough edges, and read the measurements in the repo rather than taking our word for it.",
  ossGithub: "View on GitHub",
  ossDocs: "Self-hosting docs",

  waitlistEyebrow: "Hosted",
  waitlistTitle: "Hosted Casthop is coming",
  waitlistP1:
    "Same open-source studio. We run the servers, so you don't set anything up. Self-hosting stays free forever.",
  waitlistEmail: "Email",
  waitlistEmailPh: "you@example.com",
  waitlistUse: "What would you use it for?",
  waitlistUseNone: "Choose one (optional)",
  waitlistUsePodcast: "Podcast",
  waitlistUseWebinars: "Webinars",
  waitlistUseShows: "YouTube / Twitch shows",
  waitlistUseOther: "Other",
  waitlistCompany: "Company",
  waitlistSubmit: "Join the waitlist",
  waitlistSuccess: "Check your email and click the confirmation link. You're on the list after that.",
  waitlistSaved: "Thanks, we saved your email. We'll send a confirmation link soon.",
  waitlistInvalid: "Enter a valid email.",
  waitlistError: "That didn't work. Try again in a moment.",
  waitlistPrivacy: "We'll only email this address about the hosted waitlist.",
  waitlistPrivacyLink: "Privacy",

  privacyTitle: "Privacy — Casthop",
  privacyHeading: "Privacy",
  privacyDescription: "What Casthop stores, and what email is for.",
  privacyWaitlistTitle: "Hosted waitlist",
  privacyWaitlistP1:
    "If you join the hosted waitlist, we store your email, the optional use you picked, when you signed up, when you confirmed, and the site language you used.",
  privacyWaitlistP2:
    "We send a confirmation email with a signed link. After you confirm, you are on the waitlist. We will email that address again only when hosted Casthop is ready, about founding access. We do not sell the list. We do not use it for other mail.",
  privacyWaitlistP3: "If you do not confirm, the signup stays pending and is not a waitlist member.",
  privacyStudioTitle: "Studio accounts",
  privacyStudioP1:
    "The self-hosted studio is separate. Sign-in there uses a one-time email link if the operator has mail set up. That is not the waitlist.",
  privacyCookies:
    "This site does not use advertising cookies. Page views can go to Cloudflare Web Analytics (no cookies). Clicks on Pricing and the waitlist link are stored as daily totals, without who clicked.",

  footerTagline: "Open-source browser live studio.",
  footerDocs: "Docs",
  footerGettingStarted: "Getting started",
  footerSelfHosting: "Self-hosting",
  footerConfiguration: "Configuration",
  footerArchitecture: "Architecture",
  footerProject: "Project",
  footerPrivacy: "Privacy",
  footerLicense: "Casthop is licensed under AGPL-3.0-only.",

  docsChromeTitle: "Casthop docs",
  docsChromeDescription: "Casthop documentation.",
  docsTitleSuffix: "Casthop docs",
  docsNav: "Documentation",
  docsSections: "Sections",
  searchDocs: "Search docs",
  searchHint: "Esc to close · ↑ ↓ to move · Enter to open",
  searchEmpty: "No results.",
  searchResults: "Results",
  onThisPage: "On this page",
  previous: "Previous",
  next: "Next",
  pagination: "Pagination",
  continueTo: "Continue to Getting started.",
} as const;

export type SiteMessageKey = keyof typeof en;
export type SiteMessages = Record<SiteMessageKey, string>;

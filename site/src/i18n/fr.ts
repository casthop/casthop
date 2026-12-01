import type { SiteMessages } from "./en";

const fr: SiteMessages = {
  skip: "Aller au contenu",
  brandHome: "Accueil Casthop",
  navMain: "Principal",
  navDocs: "Docs",
  navPricing: "Tarifs",
  navGithub: "GitHub",
  navGetStarted: "Commencer",
  navMenu: "Menu",
  language: "Langue",

  metaTitle: "Casthop — studio live open source dans le navigateur",
  metaDescription:
    "Studio live open source dans le navigateur. Les invités arrivent par un lien, jusqu’à six sur scène, et le composite part en direct vers plusieurs destinations RTMP, avec enregistrement.",

  heroEyebrow: "Open source · AGPL-3.0",
  heroTitle: "Passez en direct depuis un onglet, partout à la fois.",
  heroLede:
    "Casthop est un studio live que vous hébergez vous-même. Faites entrer des invités par un lien, mettez jusqu’à six personnes sur scène, et envoyez un seul composite vers YouTube, LinkedIn et X.",
  heroRepo: "Ouvrir le dépôt",
  heroDocs: "Lire la documentation",
  heroWaitlist: "Version hébergée : rejoindre la liste",
  heroAlt:
    "Le studio hôte Casthop avant le passage en direct : une cabine sombre, une scène à deux avec aperçus caméra, et le bouton blanc Passer en direct.",

  featuresTitle: "Ce qui marche aujourd’hui",
  feature1Title: "Un seul encodage, plusieurs destinations.",
  feature1Body:
    "Casthop envoie le composite vers YouTube, LinkedIn et X en RTMP en même temps. LiveKit Egress transcode une fois et réplique vers chaque URL, et un enregistrement est conservé.",
  feature1Link: "Comment fonctionnent les destinations",
  feature2Title: "Les invités arrivent par un lien.",
  feature2Body:
    "Envoyez le lien. Pas de compte, rien à installer. Ils attendent en coulisses jusqu’à ce que vous les ajoutiez à la scène, jusqu’à six en même temps. Animer le studio demande un compte connecté.",
  feature2Link: "Invités",
  feature3Title: "Flou d’arrière-plan, dans le navigateur.",
  feature3Body:
    "Le flou caméra tourne sur l’appareil avec le Selfie Segmenter de MediaPipe. Le modèle ne se charge que lorsque le flou est activé, depuis votre origine, pas un CDN.",
  feature3Link: "Architecture",
  feature4Title: "Les flux se rétablissent tout seuls.",
  feature4Body:
    "Si Egress ou un flux tombe, le studio réessaie avec backoff. Chaque destination affiche son propre statut RTMP, vous voyez laquelle est en panne.",
  feature4Link: "Statut par destination",

  ossEyebrow: "Self-host",
  ossTitle: "Vous gérez le plan média.",
  ossP1:
    "LiveKit, Egress, Redis et un relais RTMP tournent dans Docker sur votre machine ou serveur. Le plan de contrôle est un Cloudflare Worker avec Durable Objects et D1. Les clés de stream restent dans le Durable Object et ne reviennent jamais aux invités.",
  ossP2:
    "Le serveur est AGPL-3.0-only : les forks hébergés doivent publier leurs changements. C’est un prototype qui marche : prouvez le noyau, mesurez, puis peaufinez. Attendez-vous à des aspérités, et lisez les mesures du dépôt plutôt que de nous croire sur parole.",
  ossGithub: "Voir sur GitHub",
  ossDocs: "Documentation self-hosting",

  waitlistEyebrow: "Hébergé",
  waitlistTitle: "Casthop hébergé arrive",
  waitlistP1:
    "Le même studio open source. Nous gérons les serveurs, vous n’avez rien à installer. L’auto-hébergement reste gratuit pour toujours.",
  waitlistEmail: "E-mail",
  waitlistEmailPh: "vous@example.com",
  waitlistUse: "Pour quoi l’utiliseriez-vous ?",
  waitlistUseNone: "Choisir (facultatif)",
  waitlistUsePodcast: "Podcast",
  waitlistUseWebinars: "Webinaires",
  waitlistUseShows: "Émissions YouTube / Twitch",
  waitlistUseOther: "Autre",
  waitlistCompany: "Société",
  waitlistSubmit: "Rejoindre la liste",
  waitlistSuccess: "Ouvrez l’e-mail et cliquez sur le lien de confirmation. Vous serez alors sur la liste.",
  waitlistSaved: "Merci, nous avons enregistré votre e-mail. Nous enverrons le lien de confirmation bientôt.",
  waitlistInvalid: "Indiquez un e-mail valide.",
  waitlistError: "Ça n’a pas marché. Réessayez dans un instant.",
  waitlistPrivacy: "Cet e-mail ne sert qu’à la liste d’attente hébergée.",
  waitlistPrivacyLink: "Confidentialité",

  privacyTitle: "Confidentialité — Casthop",
  privacyHeading: "Confidentialité",
  privacyDescription: "Ce que Casthop enregistre, et à quoi sert l’e-mail.",
  privacyWaitlistTitle: "Liste d’attente hébergée",
  privacyWaitlistP1:
    "Si vous rejoignez la liste d’attente hébergée, nous gardons votre e-mail, l’usage facultatif choisi, la date d’inscription, la date de confirmation, et la langue du site.",
  privacyWaitlistP2:
    "Nous envoyons un e-mail de confirmation avec un lien signé. Une fois confirmé, vous êtes sur la liste. Nous réécrirons à cette adresse seulement quand Casthop hébergé sera prêt, pour l’accès fondateur. Nous ne vendons pas la liste. Nous ne l’utilisons pas pour d’autres messages.",
  privacyWaitlistP3: "Sans confirmation, l’inscription reste en attente et ne compte pas comme membre.",
  privacyStudioTitle: "Comptes du studio",
  privacyStudioP1:
    "Le studio auto-hébergé est à part. La connexion y passe par un lien e-mail à usage unique si l’opérateur a configuré le mail. Ce n’est pas la liste d’attente.",
  privacyCookies:
    "Ce site n’utilise pas de cookies publicitaires. Les pages vues peuvent aller à Cloudflare Web Analytics (sans cookies). Les clics sur Tarifs et le lien liste d’attente sont comptés par jour, sans qui a cliqué.",

  footerTagline: "Studio live open source dans le navigateur.",
  footerDocs: "Documentation",
  footerGettingStarted: "Premiers pas",
  footerSelfHosting: "Self-hosting",
  footerConfiguration: "Configuration",
  footerArchitecture: "Architecture",
  footerProject: "Projet",
  footerPrivacy: "Confidentialité",
  footerLicense: "Casthop est sous licence AGPL-3.0-only.",

  docsChromeTitle: "Documentation Casthop",
  docsChromeDescription: "Documentation de Casthop.",
  docsTitleSuffix: "Documentation Casthop",
  docsNav: "Documentation",
  docsSections: "Sections",
  searchDocs: "Rechercher dans la doc",
  searchHint: "Échap pour fermer · ↑ ↓ pour se déplacer · Entrée pour ouvrir",
  searchEmpty: "Aucun résultat.",
  searchResults: "Résultats",
  onThisPage: "Sur cette page",
  previous: "Précédent",
  next: "Suivant",
  pagination: "Pagination",
  continueTo: "Continuer vers Premiers pas.",
};

export default fr;

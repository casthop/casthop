import type { SiteMessages } from "./en";

const es: SiteMessages = {
  skip: "Saltar al contenido",
  brandHome: "Inicio de Casthop",
  navMain: "Principal",
  navDocs: "Docs",
  navPricing: "Precios",
  navGithub: "GitHub",
  navGetStarted: "Empezar",
  navMenu: "Menú",
  language: "Idioma",

  metaTitle: "Casthop — estudio en vivo de código abierto en el navegador",
  metaDescription:
    "Estudio en vivo de código abierto en el navegador. Los invitados entran con un enlace, hasta seis en escena, y la composición se transmite en vivo a varios destinos RTMP, con grabación.",

  heroEyebrow: "Código abierto · AGPL-3.0",
  heroTitle: "Transmite en vivo desde una pestaña, a todas partes a la vez.",
  heroLede:
    "Casthop es un estudio en vivo que operas tú. Trae invitados con un enlace, agrega hasta seis a escena y envía una sola composición a YouTube, LinkedIn y X.",
  heroRepo: "Abrir el repositorio",
  heroDocs: "Leer la documentación",
  heroWaitlist: "Versión alojada: únete a la lista",
  heroAlt:
    "El estudio del anfitrión en Casthop antes de transmitir: una cabina oscura, un escenario para dos con vistas previas de cámara y el botón blanco Transmitir en vivo.",

  featuresTitle: "Qué hace hoy",
  feature1Title: "Una transcodificación, varios destinos.",
  feature1Body:
    "Casthop envía la composición a YouTube, LinkedIn y X por RTMP a la vez. LiveKit Egress transcodifica una vez y reparte a cada URL, y guarda una grabación.",
  feature1Link: "Cómo funcionan los destinos",
  feature2Title: "Los invitados entran con un enlace.",
  feature2Body:
    "Envía el enlace. Sin cuenta ni instalación. Esperan entre bastidores hasta que los agregues a escena, y hasta seis personas pueden estar en escena. Para presentar hace falta una cuenta.",
  feature2Link: "Invitados",
  feature3Title: "Desenfoque de fondo, en el navegador.",
  feature3Body:
    "El desenfoque de la cámara corre en el dispositivo con el Selfie Segmenter de MediaPipe. El modelo solo se carga cuando el desenfoque está activo, y se sirve desde tu origen, no desde un CDN.",
  feature3Link: "Arquitectura",
  feature4Title: "Las transmisiones se recuperan solas.",
  feature4Body:
    "Si cae Egress o un flujo, el estudio reintenta con backoff. Cada destino muestra su propio estado RTMP, así ves cuál está caído.",
  feature4Link: "Estado por destino",

  ossEyebrow: "Self-host",
  ossTitle: "Tú operas el plano de medios.",
  ossP1:
    "LiveKit, Egress, Redis y un borde RTMP corren en Docker en tu máquina o servidor. El plano de control es un Cloudflare Worker con Durable Objects y D1. Las claves de stream quedan en el Durable Object y nunca vuelven a los invitados.",
  ossP2:
    "El servidor es AGPL-3.0-only, así que los forks hospedados deben abrir sus cambios. Es un prototipo que funciona: demuestra el núcleo, mídelo y luego pule. Habrá asperezas; lee las mediciones del repo en vez de creernos.",
  ossGithub: "Ver en GitHub",
  ossDocs: "Documentación de self-hosting",

  waitlistEyebrow: "Alojado",
  waitlistTitle: "Casthop alojado está en camino",
  waitlistP1:
    "El mismo estudio de código abierto. Nosotros operamos los servidores; tú no configuras nada. El self-hosting sigue siendo gratis para siempre.",
  waitlistEmail: "Correo",
  waitlistEmailPh: "tu@example.com",
  waitlistUse: "¿Para qué lo usarías?",
  waitlistUseNone: "Elige una (opcional)",
  waitlistUsePodcast: "Podcast",
  waitlistUseWebinars: "Webinarios",
  waitlistUseShows: "Shows en YouTube / Twitch",
  waitlistUseOther: "Otro",
  waitlistCompany: "Empresa",
  waitlistSubmit: "Unirme a la lista",
  waitlistSuccess: "Revisa el correo y pulsa el enlace de confirmación. Entonces estás en la lista.",
  waitlistSaved: "Gracias, guardamos tu correo. Te enviaremos el enlace de confirmación pronto.",
  waitlistInvalid: "Escribe un correo válido.",
  waitlistError: "No funcionó. Prueba de nuevo en un momento.",
  waitlistPrivacy: "Este correo solo lo usamos para la lista de espera alojada.",
  waitlistPrivacyLink: "Privacidad",

  privacyTitle: "Privacidad — Casthop",
  privacyHeading: "Privacidad",
  privacyDescription: "Qué guarda Casthop y para qué sirve el correo.",
  privacyWaitlistTitle: "Lista de espera alojada",
  privacyWaitlistP1:
    "Si te unes a la lista de espera alojada, guardamos tu correo, el uso opcional que elegiste, cuándo te apuntaste, cuándo confirmaste y el idioma del sitio.",
  privacyWaitlistP2:
    "Enviamos un correo de confirmación con un enlace firmado. Cuando confirmas, estás en la lista. Volveremos a escribir a esa dirección solo cuando Casthop alojado esté listo, sobre el acceso fundador. No vendemos la lista. No la usamos para otro correo.",
  privacyWaitlistP3: "Si no confirmas, el registro queda pendiente y no cuenta como miembro.",
  privacyStudioTitle: "Cuentas del estudio",
  privacyStudioP1:
    "El estudio autoalojado es aparte. El inicio de sesión allí usa un enlace de un solo uso si el operador tiene correo configurado. Eso no es la lista de espera.",
  privacyCookies:
    "Este sitio no usa cookies de publicidad. Las vistas de página pueden ir a Cloudflare Web Analytics (sin cookies). Los clics en Precios y en el enlace de la lista se cuentan por día, sin quién hizo clic.",

  footerTagline: "Estudio en vivo de código abierto en el navegador.",
  footerDocs: "Documentación",
  footerGettingStarted: "Primeros pasos",
  footerSelfHosting: "Self-hosting",
  footerConfiguration: "Configuración",
  footerArchitecture: "Arquitectura",
  footerProject: "Proyecto",
  footerPrivacy: "Privacidad",
  footerLicense: "Casthop está licenciado bajo AGPL-3.0-only.",

  docsChromeTitle: "Documentación de Casthop",
  docsChromeDescription: "Documentación de Casthop.",
  docsTitleSuffix: "Documentación Casthop",
  docsNav: "Documentación",
  docsSections: "Secciones",
  searchDocs: "Buscar en la documentación",
  searchHint: "Esc cierra · ↑ ↓ mueve · Enter abre",
  searchEmpty: "Sin resultados.",
  searchResults: "Resultados",
  onThisPage: "En esta página",
  previous: "Anterior",
  next: "Siguiente",
  pagination: "Paginación",
  continueTo: "Seguir en Primeros pasos.",
};

export default es;

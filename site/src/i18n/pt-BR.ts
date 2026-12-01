import type { SiteMessages } from "./en";

const ptBR: SiteMessages = {
  skip: "Pular para o conteúdo",
  brandHome: "Página inicial do Casthop",
  navMain: "Principal",
  navDocs: "Docs",
  navPricing: "Preços",
  navGithub: "GitHub",
  navGetStarted: "Começar",
  navMenu: "Menu",
  language: "Idioma",

  metaTitle: "Casthop — estúdio ao vivo open source no navegador",
  metaDescription:
    "Estúdio ao vivo open source no navegador. Convidados entram por um link, até seis no palco, e o vídeo final vai ao ar em vários destinos RTMP, com gravação.",

  heroEyebrow: "Open source · AGPL-3.0",
  heroTitle: "Transmita ao vivo pelo navegador, em todos os destinos de uma vez.",
  heroLede:
    "Casthop é um estúdio ao vivo que você mesmo opera. Chame convidados por um link, coloque até seis no palco e envie um único vídeo final para YouTube, LinkedIn e X.",
  heroRepo: "Abrir o repositório",
  heroDocs: "Ler a documentação",
  heroWaitlist: "Versão hospedada: entre na lista",
  heroAlt:
    "O estúdio do apresentador no Casthop antes de entrar ao vivo: uma cabine escura, um palco para duas pessoas com prévias de câmera e o botão branco Transmitir ao vivo.",

  featuresTitle: "O que já funciona",
  feature1Title: "Uma transcodificação, vários destinos.",
  feature1Body:
    "O Casthop manda o vídeo final para YouTube, LinkedIn e X via RTMP ao mesmo tempo. O LiveKit Egress transcodifica uma vez e replica para cada URL, e a gravação fica junto.",
  feature1Link: "Como funcionam os destinos",
  feature2Title: "Convidados entram por um link.",
  feature2Body:
    "Envie o link. Sem conta, sem instalar. Eles esperam nos bastidores até você chamar, e até seis pessoas podem estar no palco. Para apresentar, é preciso estar logado.",
  feature2Link: "Convidados",
  feature3Title: "Desfoque de fundo, no próprio navegador.",
  feature3Body:
    "O desfoque da câmera roda no dispositivo com o Selfie Segmenter do MediaPipe. O modelo só carrega quando o desfoque está ligado, e vem da sua origem — não de um CDN.",
  feature3Link: "Arquitetura",
  feature4Title: "As transmissões se recuperam sozinhas.",
  feature4Body:
    "Se o Egress ou um fluxo cair, o estúdio tenta de novo com backoff. Cada destino mostra o próprio status RTMP, então você vê qual está fora.",
  feature4Link: "Status por destino",

  ossEyebrow: "Self-host",
  ossTitle: "Você opera o plano de mídia.",
  ossP1:
    "LiveKit, Egress, Redis e uma borda RTMP sobem no Docker, na sua máquina ou no servidor. O plano de controle é um Cloudflare Worker com Durable Objects e D1. As chaves de stream ficam no Durable Object e nunca voltam para convidados.",
  ossP2:
    "O servidor é AGPL-3.0-only, então forks hospedados precisam abrir as mudanças. É um protótipo que funciona: provar o núcleo, medir, depois polir. Espere arestas, e leia as medições no repositório em vez de confiar na nossa palavra.",
  ossGithub: "Ver no GitHub",
  ossDocs: "Documentação de self-hosting",

  waitlistEyebrow: "Hospedado",
  waitlistTitle: "O Casthop hospedado está a caminho",
  waitlistP1:
    "O mesmo estúdio open source. A gente opera os servidores; você não configura nada. Self-hosting continua grátis para sempre.",
  waitlistEmail: "E-mail",
  waitlistEmailPh: "voce@example.com",
  waitlistUse: "Para que você usaria?",
  waitlistUseNone: "Escolha (opcional)",
  waitlistUsePodcast: "Podcast",
  waitlistUseWebinars: "Webinars",
  waitlistUseShows: "Programas no YouTube / Twitch",
  waitlistUseOther: "Outro",
  waitlistCompany: "Empresa",
  waitlistSubmit: "Entrar na lista",
  waitlistSuccess: "Abra o e-mail e clique no link de confirmação. Depois disso você está na lista.",
  waitlistSaved: "Obrigado, guardamos seu e-mail. Enviaremos o link de confirmação em breve.",
  waitlistInvalid: "Digite um e-mail válido.",
  waitlistError: "Não deu certo. Tente de novo daqui a pouco.",
  waitlistPrivacy: "Este e-mail só entra na lista de espera hospedada.",
  waitlistPrivacyLink: "Privacidade",

  privacyTitle: "Privacidade — Casthop",
  privacyHeading: "Privacidade",
  privacyDescription: "O que o Casthop guarda, e para que serve o e-mail.",
  privacyWaitlistTitle: "Lista de espera hospedada",
  privacyWaitlistP1:
    "Se você entra na lista de espera hospedada, guardamos o e-mail, o uso opcional que você escolheu, quando se inscreveu, quando confirmou e o idioma do site.",
  privacyWaitlistP2:
    "Enviamos um e-mail de confirmação com um link assinado. Depois de confirmar, você está na lista. Só voltamos a escrever para esse endereço quando o Casthop hospedado estiver pronto, sobre o acesso de fundador. Não vendemos a lista. Não usamos para outro e-mail.",
  privacyWaitlistP3: "Se você não confirmar, a inscrição fica pendente e não conta como membro.",
  privacyStudioTitle: "Contas do estúdio",
  privacyStudioP1:
    "O estúdio self-hosted é separado. O login lá usa um link de e-mail de uso único se o operador tiver e-mail configurado. Isso não é a lista de espera.",
  privacyCookies:
    "Este site não usa cookies de publicidade. Visualizações de página podem ir para o Cloudflare Web Analytics (sem cookies). Cliques em Preços e no link da lista são contados por dia, sem quem clicou.",

  footerTagline: "Estúdio ao vivo open source no navegador.",
  footerDocs: "Docs",
  footerGettingStarted: "Primeiros passos",
  footerSelfHosting: "Self-hosting",
  footerConfiguration: "Configuração",
  footerArchitecture: "Arquitetura",
  footerProject: "Projeto",
  footerPrivacy: "Privacidade",
  footerLicense: "O Casthop é licenciado sob AGPL-3.0-only.",

  docsChromeTitle: "Docs do Casthop",
  docsChromeDescription: "Documentação do Casthop.",
  docsTitleSuffix: "Docs do Casthop",
  docsNav: "Documentação",
  docsSections: "Seções",
  searchDocs: "Buscar na documentação",
  searchHint: "Esc fecha · ↑ ↓ navega · Enter abre",
  searchEmpty: "Nenhum resultado.",
  searchResults: "Resultados",
  onThisPage: "Nesta página",
  previous: "Anterior",
  next: "Próximo",
  pagination: "Paginação",
  continueTo: "Continuar em Primeiros passos.",
};

export default ptBR;

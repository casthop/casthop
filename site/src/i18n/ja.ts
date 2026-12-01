import type { SiteMessages } from "./en";

const ja: SiteMessages = {
  skip: "本文へスキップ",
  brandHome: "Casthop ホーム",
  navMain: "メイン",
  navDocs: "ドキュメント",
  navPricing: "料金",
  navGithub: "GitHub",
  navGetStarted: "始める",
  navMenu: "メニュー",
  language: "言語",

  metaTitle: "Casthop — ブラウザで動くオープンソースのライブスタジオ",
  metaDescription:
    "ブラウザで動くオープンソースのライブスタジオ。ゲストはリンクから参加、ステージは最大6人。合成映像を複数の RTMP 先へ同時配信し、録画も残します。",

  heroEyebrow: "オープンソース · AGPL-3.0",
  heroTitle: "ブラウザのタブから、どこへでも同時にライブ配信。",
  heroLede:
    "Casthop は自分で運用するライブスタジオです。リンクでゲストを呼び、最大6人をステージに上げ、1本の合成映像を YouTube、LinkedIn、X へ送ります。",
  heroRepo: "リポジトリを開く",
  heroDocs: "ドキュメントを読む",
  heroWaitlist: "ホスト版：ウェイトリストに登録",
  heroAlt:
    "ライブ配信前の Casthop ホストスタジオ。暗いブース、カメラプレビューのある2人のステージ、白いライブ配信ボタン。",

  featuresTitle: "いまできること",
  feature1Title: "1回のエンコードで、複数の配信先へ。",
  feature1Body:
    "Casthop は合成映像を YouTube、LinkedIn、X へ RTMP で同時に送ります。LiveKit Egress が一度トランスコードして各 URL に配り、録画も残します。",
  feature1Link: "配信先のしくみ",
  feature2Title: "ゲストはリンクから参加。",
  feature2Body:
    "ゲストリンクを送るだけ。アカウントもインストールも不要です。控室で待ち、あなたがステージに上げます。同時に最大6人。ホスト側はログインが必要です。",
  feature2Link: "ゲスト",
  feature3Title: "背景ぼかしは、ブラウザの中で。",
  feature3Body:
    "カメラのぼかしは端末上で MediaPipe の Selfie Segmenter が処理します。モデルはぼかしをオンにしたときだけ、自分のオリジンから読み込みます。CDN は使いません。",
  feature3Link: "アーキテクチャ",
  feature4Title: "配信は、止まっても自動で復旧する。",
  feature4Body:
    "Egress やストリームが落ちると、スタジオは間隔を空けながら再試行します。配信先ごとに RTMP の状態が出るので、どれが止まったか分かります。",
  feature4Link: "配信先ごとの状態",

  ossEyebrow: "セルフホスト",
  ossTitle: "メディアプレーンは、あなたが動かす。",
  ossP1:
    "LiveKit、Egress、Redis、RTMP エッジは Docker で、自分のマシンかサーバー上で動かします。コントロールプレーンは Durable Objects と D1 付きの Cloudflare Worker です。ストリームキーは Durable Object に留まり、ゲストには返されません。",
  ossP2:
    "サーバーは AGPL-3.0-only なので、ホストするフォークは変更を公開する必要があります。動くプロトタイプです。まず中核を確かめ、計測し、それから磨く段階なので、粗い部分が残っています。数字は、こちらの言葉ではなくリポジトリの計測結果で確かめてください。",
  ossGithub: "GitHub で見る",
  ossDocs: "セルフホストのドキュメント",

  waitlistEyebrow: "ホスト版",
  waitlistTitle: "ホスト版 Casthop を準備しています",
  waitlistP1:
    "同じオープンソースのスタジオです。サーバーはこちらで動かします。セットアップは不要です。セルフホストは、ずっと無料のままです。",
  waitlistEmail: "メール",
  waitlistEmailPh: "you@example.com",
  waitlistUse: "何に使いますか？",
  waitlistUseNone: "選ぶ（任意）",
  waitlistUsePodcast: "ポッドキャスト",
  waitlistUseWebinars: "ウェビナー",
  waitlistUseShows: "YouTube / Twitch の番組",
  waitlistUseOther: "その他",
  waitlistCompany: "会社",
  waitlistSubmit: "ウェイトリストに登録",
  waitlistSuccess: "メールの確認リンクを開いてください。そのあと、リストに入ります。",
  waitlistSaved: "メールアドレスを保存しました。確認リンクは間もなく送ります。",
  waitlistInvalid: "正しいメールアドレスを入力してください。",
  waitlistError: "うまくいきませんでした。少ししてからもう一度。",
  waitlistPrivacy: "このアドレスは、ホスト版のウェイトリストにだけ使います。",
  waitlistPrivacyLink: "プライバシー",

  privacyTitle: "プライバシー — Casthop",
  privacyHeading: "プライバシー",
  privacyDescription: "Casthop が保存するものと、メールの使い方。",
  privacyWaitlistTitle: "ホスト版ウェイトリスト",
  privacyWaitlistP1:
    "ホスト版のウェイトリストに登録すると、メールアドレス、任意の用途、登録した日時、確認した日時、サイトの言語を保存します。",
  privacyWaitlistP2:
    "署名付きリンクの確認メールを送ります。確認するとウェイトリストのメンバーになります。ホスト版 Casthop の準備ができたとき、創設メンバー向けの案内で、そのアドレスにだけもう一度メールします。リストは売りません。ほかの案内には使いません。",
  privacyWaitlistP3: "確認しない場合、登録は保留のまま、メンバーには数えません。",
  privacyStudioTitle: "スタジオのアカウント",
  privacyStudioP1:
    "セルフホストのスタジオは別です。運営者がメールを設定していれば、そこでのサインインは一度きりのリンクです。ウェイトリストではありません。",
  privacyCookies:
    "このサイトは広告クッキーを使いません。ページビューは Cloudflare Web Analytics に送ることがあります（クッキーなし）。料金とウェイトリストのクリックは日ごとの件数だけで、誰がクリックしたかは保存しません。",

  footerTagline: "ブラウザで動くオープンソースのライブスタジオ。",
  footerDocs: "ドキュメント",
  footerGettingStarted: "はじめに",
  footerSelfHosting: "セルフホスト",
  footerConfiguration: "設定",
  footerArchitecture: "アーキテクチャ",
  footerProject: "プロジェクト",
  footerPrivacy: "プライバシー",
  footerLicense: "Casthop は AGPL-3.0-only でライセンスされています。",

  docsChromeTitle: "Casthop ドキュメント",
  docsChromeDescription: "Casthop のドキュメント。",
  docsTitleSuffix: "Casthop ドキュメント",
  docsNav: "ドキュメント",
  docsSections: "セクション",
  searchDocs: "ドキュメントを検索",
  searchHint: "Esc で閉じる · ↑ ↓ で移動 · Enter で開く",
  searchEmpty: "一致する結果がありません。",
  searchResults: "結果",
  onThisPage: "このページ内",
  previous: "前へ",
  next: "次へ",
  pagination: "ページ送り",
  continueTo: "「はじめに」へ進む。",
};

export default ja;

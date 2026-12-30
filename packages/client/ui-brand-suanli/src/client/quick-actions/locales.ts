/** Copy for the creation shortcuts under the blank-home composer. */

/** Dictionary keys of the creation shortcuts namespace. */
export type QuickActionKey =
  | 'aria.label'
  | 'aria.examples'
  | 'action.slides'
  | 'action.word'
  | 'action.image'
  | 'action.video'
  | 'action.music'
  | 'action.dialogue'
  | 'example.slides.launch'
  | 'example.slides.course'
  | 'example.word.monthly'
  | 'example.word.research'
  | 'example.image.poster'
  | 'example.image.illustration'
  | 'example.video.product'
  | 'example.video.city'
  | 'example.music.promo'
  | 'example.music.song'
  | 'example.dialogue.podcast'
  | 'example.dialogue.service'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Creation shortcuts rendered under the blank-home composer. */
    quickActions: QuickActionKey
  }
}

/** English copy. */
export const en: Record<QuickActionKey, string> = {
  'aria.label': 'Creation shortcuts',
  'aria.examples': '{action} examples',
  'action.slides': 'Slides',
  'action.word': 'Word report',
  'action.image': 'Image',
  'action.video': 'Video',
  'action.music': 'Music',
  'action.dialogue': 'Dialogue',
  'example.slides.launch': 'A 6-page internal launch deck for our new family photo sharing, presenting to the whole company next week',
  'example.slides.course': 'A 10-page physics lesson deck on buoyancy, with experiment diagrams students can follow',
  'example.word.monthly': 'Write a monthly work report covering this month\'s progress, key metrics, and next month\'s plan as a Word document',
  'example.word.research': 'Turn this material into a project research report for leadership, with conclusions, supporting data, and recommended actions as a Word document',
  'example.image.poster': 'Create a product launch poster: minimalist tech style, featuring our smart speaker, 16:9',
  'example.image.illustration': 'Draw a set of 4 healing-style cat illustrations for phone wallpapers',
  'example.video.product': 'Generate a 5-second product clip: a smart speaker playing music in a sunlit living room, slow camera push-in',
  'example.video.city': 'Make an 8-second city night timelapse with a cyberpunk palette for an opening sequence',
  'example.music.promo': 'Compose a 30-second upbeat electronic background track for a product launch video, instrumental only',
  'example.music.song': 'Write a Chinese-style song about spring rain in Jiangnan, female vocals, vivid lyrics',
  'example.dialogue.podcast': 'Write a 3-minute podcast dialogue script where two people discuss how AI changes everyday work, keeping it light and fun',
  'example.dialogue.service': 'Design a customer-service dialogue example covering common questions and polite responses',
}

/** Chinese copy. */
export const zh: Record<QuickActionKey, string> = {
  'aria.label': '快捷创作入口',
  'aria.examples': '{action}示例',
  'action.slides': '制作 PPT',
  'action.word': '汇报 Word',
  'action.image': '生图',
  'action.video': '生视频',
  'action.music': '生音乐',
  'action.dialogue': '生对话',
  'example.slides.launch': '下周给全公司讲新上线的家庭共享相册，做 6 页内部发布会 PPT',
  'example.slides.course': '初二物理《浮力》课件，10 页，要有实验示意，学生看得懂就行',
  'example.word.monthly': '帮我写一份月度工作汇报，涵盖本月进展、关键数据和下月计划，输出 Word 文档',
  'example.word.research': '把这份材料整理成给管理层看的项目调研报告，要有结论、数据支撑和行动建议，输出 Word 文档',
  'example.image.poster': '生成一张新品发布海报：极简科技风，主体是我们的智能音箱，16:9',
  'example.image.illustration': '画一组治愈系猫咪插画，4 张，适合做手机壁纸',
  'example.video.product': '生成一段 5 秒的产品短片：智能音箱在清晨的客厅里播放音乐，镜头缓慢推进',
  'example.video.city': '做一段 8 秒的城市夜景延时视频，赛博朋克色调，适合做开场片头',
  'example.music.promo': '做一首 30 秒的轻快电子背景乐，适合产品发布视频开场，不要人声',
  'example.music.song': '写一首古风歌曲，主题是江南春雨，女声，歌词有画面感',
  'example.dialogue.podcast': '帮我写一段 3 分钟的播客对话脚本，两个人聊 AI 如何改变日常工作，轻松有趣',
  'example.dialogue.service': '设计一段客服与用户的对话示例，覆盖常见问题和礼貌回应',
}

/** Japanese copy. */
export const ja: Record<QuickActionKey, string> = {
  'aria.label': '作成ショートカット',
  'aria.examples': '{action}の例',
  'action.slides': 'スライド',
  'action.word': 'Word レポート',
  'action.image': '画像',
  'action.video': '動画',
  'action.music': '音楽',
  'action.dialogue': '会話',
  'example.slides.launch': '来週全社で共有する新しい家族向け写真共有サービスの社内発表用スライドを6ページで作成',
  'example.slides.course': '中学2年の物理「浮力」の授業用スライドを10ページで。実験の図解を入れ、生徒にわかりやすく',
  'example.word.monthly': '今月の進捗、重要な数値、来月の計画をまとめた月次業務報告書を Word 文書で作成してください',
  'example.word.research': 'この資料を経営層向けのプロジェクト調査報告書に整理してください。結論、データの裏付け、行動提案を含め、Word 文書で出力してください',
  'example.image.poster': '新製品発表のポスターを生成してください。ミニマルなテック系スタイルで、主役はスマートスピーカー、16:9',
  'example.image.illustration': '癒やし系の猫イラストを4枚生成してください。スマートフォンの壁紙向け',
  'example.video.product': '5秒の製品紹介クリップを生成してください。朝日が差すリビングでスマートスピーカーが音楽を再生し、カメラがゆっくり寄る',
  'example.video.city': '8秒の都市夜景のタイムラプス動画を作成してください。サイバーパンク調で、オープニング映像に最適',
  'example.music.promo': '製品発表動画の冒頭向けに、30秒の軽快なエレクトロニックBGMを作曲してください。ボーカルなし',
  'example.music.song': '江南の春雨をテーマにした古風な楽曲を書いてください。女性ボーカルで、歌詞は情景が浮かぶもの',
  'example.dialogue.podcast': 'AIが日常の仕事をどう変えるかを2人で語る、3分間のポッドキャスト台本を書いてください。気軽で楽しい雰囲気で',
  'example.dialogue.service': 'よくある質問への対応と丁寧な返答を含む、カスタマーサポートとユーザーの会話例を考えてください',
}

/** Spanish copy. */
export const es: Record<QuickActionKey, string> = {
  'aria.label': 'Accesos de creación',
  'aria.examples': 'Ejemplos de {action}',
  'action.slides': 'Diapositivas',
  'action.word': 'Informe Word',
  'action.image': 'Imagen',
  'action.video': 'Vídeo',
  'action.music': 'Música',
  'action.dialogue': 'Diálogo',
  'example.slides.launch': 'Prepara una presentación interna de 6 diapositivas sobre nuestro nuevo álbum familiar compartido para presentarla a toda la empresa la semana que viene',
  'example.slides.course': 'Una presentación de 10 diapositivas para una clase de física de 2.º de secundaria sobre la flotación, con diagramas de experimentos que los estudiantes puedan seguir',
  'example.word.monthly': 'Escribe un informe mensual de trabajo en Word que cubra los avances del mes, las métricas clave y el plan para el mes que viene',
  'example.word.research': 'Convierte este material en un informe de investigación de proyecto para la dirección, en Word, con conclusiones, datos de apoyo y acciones recomendadas',
  'example.image.poster': 'Crea un póster de lanzamiento de producto: estilo tecnológico minimalista, con nuestro altavoz inteligente como protagonista, 16:9',
  'example.image.illustration': 'Dibuja un conjunto de 4 ilustraciones de gatos estilo sanador para fondos de pantalla del móvil',
  'example.video.product': 'Genera un clip de producto de 5 segundos: un altavoz inteligente reproduce música en un salón iluminado por el sol, con un lento acercamiento de cámara',
  'example.video.city': 'Haz un timelapse nocturno de la ciudad de 8 segundos con paleta cyberpunk para una secuencia de apertura',
  'example.music.promo': 'Compón una pista electrónica alegre de 30 segundos para la apertura de un vídeo de lanzamiento, solo instrumental',
  'example.music.song': 'Escribe una canción de estilo antiguo chino sobre la lluvia de primavera en Jiangnan, con voz femenina y letras evocadoras',
  'example.dialogue.podcast': 'Escribe un guion de podcast de 3 minutos en el que dos personas hablen de cómo la IA cambia el trabajo diario, con un tono ligero y divertido',
  'example.dialogue.service': 'Diseña un ejemplo de conversación entre atención al cliente y un usuario que cubra preguntas frecuentes y respuestas amables',
}

/** French copy. */
export const fr: Record<QuickActionKey, string> = {
  'aria.label': 'Raccourcis de création',
  'aria.examples': 'Exemples : {action}',
  'action.slides': 'Diapositives',
  'action.word': 'Rapport Word',
  'action.image': 'Image',
  'action.video': 'Vidéo',
  'action.music': 'Musique',
  'action.dialogue': 'Dialogue',
  'example.slides.launch': 'Prépare une présentation interne de 6 diapositives sur notre nouvel album photo familial partagé, à présenter à toute l\'entreprise la semaine prochaine',
  'example.slides.course': 'Une présentation de 10 diapositives pour un cours de physique de 4e sur la poussée d\'Archimède, avec des schémas d\'expérience accessibles aux élèves',
  'example.word.monthly': 'Rédige un rapport mensuel de travail au format Word couvrant les avancées du mois, les indicateurs clés et le plan du mois suivant',
  'example.word.research': 'Transforme ce document en rapport d\'étude de projet pour la direction, au format Word, avec conclusions, données à l\'appui et actions recommandées',
  'example.image.poster': 'Crée une affiche de lancement produit : style technologique minimaliste, avec notre enceinte connectée en vedette, 16:9',
  'example.image.illustration': 'Dessine une série de 4 illustrations de chats apaisantes pour fonds d\'écran de téléphone',
  'example.video.product': 'Génère un clip produit de 5 secondes : une enceinte connectée diffuse de la musique dans un salon baigné de soleil, léger zoom avant',
  'example.video.city': 'Réalise un timelapse nocturne de la ville de 8 secondes, palette cyberpunk, idéal pour un générique d\'ouverture',
  'example.music.promo': 'Compose une musique électronique entraînante de 30 secondes pour l\'ouverture d\'une vidéo de lancement, sans voix',
  'example.music.song': 'Écris une chanson de style classique chinois sur la pluie de printemps à Jiangnan, voix féminine, paroles évocatrices',
  'example.dialogue.podcast': 'Écris un script de podcast de 3 minutes où deux personnes discutent de la façon dont l\'IA change le travail au quotidien, sur un ton léger et amusant',
  'example.dialogue.service': 'Conçois un exemple de dialogue entre un service client et un utilisateur couvrant les questions fréquentes et des réponses courtoises',
}

/** German copy. */
export const de: Record<QuickActionKey, string> = {
  'aria.label': 'Erstellungs-Shortcuts',
  'aria.examples': 'Beispiele für {action}',
  'action.slides': 'Folien',
  'action.word': 'Word-Bericht',
  'action.image': 'Bild',
  'action.video': 'Video',
  'action.music': 'Musik',
  'action.dialogue': 'Dialog',
  'example.slides.launch': 'Erstelle eine interne Präsentation mit 6 Folien zu unserem neuen geteilten Familienalbum, die wir nächste Woche dem gesamten Unternehmen vorstellen',
  'example.slides.course': 'Eine Präsentation mit 10 Folien für den Physikunterricht der 8. Klasse zum Thema Auftrieb, mit Versuchsskizzen, die Schüler verstehen',
  'example.word.monthly': 'Schreibe einen monatlichen Arbeitsbericht als Word-Dokument mit den Fortschritten, wichtigen Kennzahlen und dem Plan für den nächsten Monat',
  'example.word.research': 'Fasse dieses Material zu einem Projektbericht für die Geschäftsleitung als Word-Dokument zusammen, mit Schlussfolgerungen, Belegen und Handlungsempfehlungen',
  'example.image.poster': 'Erstelle ein Produktlaunch-Poster: minimalistischer Tech-Stil, im Mittelpunkt unser Smart Speaker, 16:9',
  'example.image.illustration': 'Zeichne vier beruhigende Katzenillustrationen als Handy-Hintergründe',
  'example.video.product': 'Generiere einen 5-sekündigen Produktclip: ein Smart Speaker spielt Musik in einem sonnigen Wohnzimmer, langsame Kamerafahrt nach vorn',
  'example.video.city': 'Erstelle einen 8-sekündigen Zeitraffer der Stadt bei Nacht mit Cyberpunk-Farbpalette für eine Eröffnungssequenz',
  'example.music.promo': 'Komponiere eine 30-sekündige fröhliche Elektronik-Musik für den Auftakt eines Produktlaunch-Videos, ohne Gesang',
  'example.music.song': 'Schreibe ein Lied im klassischen chinesischen Stil über Frühlingsregen in Jiangnan, weibliche Stimme, bildhafte Texte',
  'example.dialogue.podcast': 'Schreibe ein 3-minütiges Podcast-Drehbuch, in dem zwei Personen leicht und unterhaltsam darüber sprechen, wie KI den Arbeitsalltag verändert',
  'example.dialogue.service': 'Entwirf ein Beispielgespräch zwischen Kundenservice und Nutzer, das häufige Fragen und höfliche Antworten abdeckt',
}

/** Russian copy. */
export const ru: Record<QuickActionKey, string> = {
  'aria.label': 'Быстрые действия',
  'aria.examples': 'Примеры: {action}',
  'action.slides': 'Презентация',
  'action.word': 'Отчёт Word',
  'action.image': 'Картинка',
  'action.video': 'Видео',
  'action.music': 'Музыка',
  'action.dialogue': 'Диалог',
  'example.slides.launch': 'Сделай внутреннюю презентацию из 6 слайдов о новом общем семейном фотоальбоме, которую на следующей неделе покажем всей компании',
  'example.slides.course': 'Презентация из 10 слайдов для урока физики в 8 классе по теме «Архимедова сила», с понятными схемами опытов',
  'example.word.monthly': 'Напиши ежемесячный рабочий отчёт в Word: прогресс за месяц, ключевые показатели и план на следующий месяц',
  'example.word.research': 'Преврати эти материалы в проектный аналитический отчёт для руководства в формате Word: выводы, подтверждающие данные и рекомендуемые действия',
  'example.image.poster': 'Создай постер к запуску продукта: минималистичный технологичный стиль, в центре — наша умная колонка, 16:9',
  'example.image.illustration': 'Нарисуй набор из 4 уютных иллюстраций с котами для обоев телефона',
  'example.video.product': 'Сгенерируй 5-секундный ролик о продукте: умная колонка играет музыку в залитой солнцем гостиной, плавный наезд камеры',
  'example.video.city': 'Сделай 8-секундный ночной таймлапс города в киберпанк-палитре для вступительной заставки',
  'example.music.promo': 'Сочини 30-секундную бодрую электронную композицию для начала видео о запуске продукта, без вокала',
  'example.music.song': 'Напиши песню в старинном китайском стиле о весеннем дожде в Цзяннани, женский вокал, образный текст',
  'example.dialogue.podcast': 'Напиши сценарий трёхминутного подкаста, где двое легко и весело обсуждают, как ИИ меняет повседневную работу',
  'example.dialogue.service': 'Придумай пример диалога между службой поддержки и пользователем с типичными вопросами и вежливыми ответами',
}

/** Portuguese copy. */
export const pt: Record<QuickActionKey, string> = {
  'aria.label': 'Atalhos de criação',
  'aria.examples': 'Exemplos de {action}',
  'action.slides': 'Apresentação',
  'action.word': 'Relatório Word',
  'action.image': 'Imagem',
  'action.video': 'Vídeo',
  'action.music': 'Música',
  'action.dialogue': 'Diálogo',
  'example.slides.launch': 'Prepare uma apresentação interna de 6 slides sobre nosso novo álbum de fotos compartilhado da família para apresentar a toda a empresa na próxima semana',
  'example.slides.course': 'Uma apresentação de 10 slides para uma aula de física do 8.º ano sobre empuxo, com diagramas de experimentos que os alunos consigam acompanhar',
  'example.word.monthly': 'Escreva um relatório mensal de trabalho em Word cobrindo os avanços do mês, as métricas principais e o plano para o próximo mês',
  'example.word.research': 'Transforme este material em um relatório de pesquisa de projeto para a liderança, em Word, com conclusões, dados de apoio e ações recomendadas',
  'example.image.poster': 'Crie um pôster de lançamento de produto: estilo tecnológico minimalista, com nossa caixa de som inteligente em destaque, 16:9',
  'example.image.illustration': 'Desenhe um conjunto de 4 ilustrações de gatos em estilo acolhedor para papéis de parede de celular',
  'example.video.product': 'Gere um clipe de produto de 5 segundos: uma caixa de som inteligente tocando música em uma sala iluminada pelo sol, com aproximação lenta da câmera',
  'example.video.city': 'Faça um timelapse noturno da cidade de 8 segundos com paleta cyberpunk para uma abertura',
  'example.music.promo': 'Componha uma faixa eletrônica animada de 30 segundos para a abertura de um vídeo de lançamento, sem vocais',
  'example.music.song': 'Escreva uma canção no estilo chinês clássico sobre a chuva de primavera em Jiangnan, voz feminina, letra com imagens vívidas',
  'example.dialogue.podcast': 'Escreva um roteiro de podcast de 3 minutos em que duas pessoas conversam de forma leve e divertida sobre como a IA muda o trabalho cotidiano',
  'example.dialogue.service': 'Crie um exemplo de diálogo entre atendimento ao cliente e usuário cobrindo perguntas frequentes e respostas educadas',
}

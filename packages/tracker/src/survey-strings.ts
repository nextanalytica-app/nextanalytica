/**
 * The survey's words in each language (q.js, survey.ts): `q` the question, `c` the six choices in the order of
 * `CHOICES` (Google search, an AI assistant, Instagram or Facebook, TikTok or YouTube, a friend or colleague, Other),
 * `x` close, `s` send, `p` the hint in Other's field, `t` the thanks. build.mjs writes each language to its own file,
 * loaded by its SHA-384 only for a page in that language, so neither t.js nor q.js carries them. Plain text only: the
 * card sets them as text, and a test keeps < and > out.
 */
export type Strings = { q: string; c: string[]; x: string; s: string; p: string; t: string };

/** The languages written right to left: the card turns and sits in the bottom left corner. */
export const RTL = ["ar", "he"];

export const SURVEY_STRINGS: Record<string, Strings> = {
  en: { q: "How did you hear about us?", c: ["Google search", "ChatGPT or another AI assistant", "Instagram or Facebook", "TikTok or YouTube", "A friend or colleague", "Other"], x: "Close", s: "Send", p: "Where?", t: "Thank you!" },
  uk: { q: "Як ви про нас дізналися?", c: ["Пошук Google", "ChatGPT чи інший ШІ-асистент", "Instagram або Facebook", "TikTok або YouTube", "Від друга чи колеги", "Інше"], x: "Закрити", s: "Надіслати", p: "Де саме?", t: "Дякуємо!" },
  de: { q: "Wie haben Sie von uns erfahren?", c: ["Google-Suche", "ChatGPT oder ein anderer KI-Assistent", "Instagram oder Facebook", "TikTok oder YouTube", "Freunde oder Kollegen", "Sonstiges"], x: "Schließen", s: "Senden", p: "Wo genau?", t: "Vielen Dank!" },
  fr: { q: "Comment avez-vous entendu parler de nous ?", c: ["Recherche Google", "ChatGPT ou un autre assistant IA", "Instagram ou Facebook", "TikTok ou YouTube", "Un ami ou un collègue", "Autre"], x: "Fermer", s: "Envoyer", p: "Où exactement ?", t: "Merci !" },
  it: { q: "Come ci hai conosciuto?", c: ["Ricerca Google", "ChatGPT o un altro assistente IA", "Instagram o Facebook", "TikTok o YouTube", "Un amico o un collega", "Altro"], x: "Chiudi", s: "Invia", p: "Dove?", t: "Grazie!" },
  es: { q: "¿Cómo nos conociste?", c: ["Búsqueda en Google", "ChatGPT u otro asistente de IA", "Instagram o Facebook", "TikTok o YouTube", "Un amigo o colega", "Otro"], x: "Cerrar", s: "Enviar", p: "¿Dónde?", t: "¡Gracias!" },
  pt: { q: "Como você nos conheceu?", c: ["Pesquisa no Google", "ChatGPT ou outro assistente de IA", "Instagram ou Facebook", "TikTok ou YouTube", "Um amigo ou colega", "Outro"], x: "Fechar", s: "Enviar", p: "Onde?", t: "Obrigado!" },
  pl: { q: "Skąd o nas wiesz?", c: ["Wyszukiwarka Google", "ChatGPT lub inny asystent AI", "Instagram lub Facebook", "TikTok lub YouTube", "Od znajomego lub współpracownika", "Inne"], x: "Zamknij", s: "Wyślij", p: "Skąd?", t: "Dziękujemy!" },
  nl: { q: "Hoe heb je over ons gehoord?", c: ["Zoeken op Google", "ChatGPT of een andere AI-assistent", "Instagram of Facebook", "TikTok of YouTube", "Een vriend of collega", "Anders"], x: "Sluiten", s: "Versturen", p: "Waar?", t: "Bedankt!" },
  cs: { q: "Jak jste se o nás dozvěděli?", c: ["Vyhledávání Google", "ChatGPT nebo jiný AI asistent", "Instagram nebo Facebook", "TikTok nebo YouTube", "Od přítele nebo kolegy", "Jinak"], x: "Zavřít", s: "Odeslat", p: "Kde?", t: "Děkujeme!" },
  sk: { q: "Ako ste sa o nás dozvedeli?", c: ["Vyhľadávanie Google", "ChatGPT alebo iný AI asistent", "Instagram alebo Facebook", "TikTok alebo YouTube", "Od priateľa alebo kolegu", "Inak"], x: "Zavrieť", s: "Odoslať", p: "Kde?", t: "Ďakujeme!" },
  ro: { q: "Cum ați aflat de noi?", c: ["Căutare pe Google", "ChatGPT sau alt asistent AI", "Instagram sau Facebook", "TikTok sau YouTube", "De la un prieten sau coleg", "Altceva"], x: "Închide", s: "Trimite", p: "Unde?", t: "Mulțumim!" },
  hu: { q: "Honnan hallott rólunk?", c: ["Google-keresés", "ChatGPT vagy más MI-asszisztens", "Instagram vagy Facebook", "TikTok vagy YouTube", "Baráttól vagy kollégától", "Máshonnan"], x: "Bezárás", s: "Küldés", p: "Honnan?", t: "Köszönjük!" },
  sv: { q: "Hur hörde du talas om oss?", c: ["Google-sökning", "ChatGPT eller en annan AI-assistent", "Instagram eller Facebook", "TikTok eller YouTube", "En vän eller kollega", "Annat"], x: "Stäng", s: "Skicka", p: "Var?", t: "Tack!" },
  da: { q: "Hvordan hørte du om os?", c: ["Google-søgning", "ChatGPT eller en anden AI-assistent", "Instagram eller Facebook", "TikTok eller YouTube", "En ven eller kollega", "Andet"], x: "Luk", s: "Send", p: "Hvor?", t: "Tak!" },
  fi: { q: "Mistä kuulit meistä?", c: ["Google-haku", "ChatGPT tai muu tekoälyavustaja", "Instagram tai Facebook", "TikTok tai YouTube", "Ystävältä tai kollegalta", "Muualta"], x: "Sulje", s: "Lähetä", p: "Mistä?", t: "Kiitos!" },
  no: { q: "Hvordan hørte du om oss?", c: ["Google-søk", "ChatGPT eller en annen KI-assistent", "Instagram eller Facebook", "TikTok eller YouTube", "En venn eller kollega", "Annet"], x: "Lukk", s: "Send", p: "Hvor?", t: "Takk!" },
  el: { q: "Πώς μάθατε για εμάς;", c: ["Αναζήτηση στο Google", "ChatGPT ή άλλος βοηθός ΤΝ", "Instagram ή Facebook", "TikTok ή YouTube", "Από φίλο ή συνάδελφο", "Άλλο"], x: "Κλείσιμο", s: "Αποστολή", p: "Πού;", t: "Ευχαριστούμε!" },
  bg: { q: "Как научихте за нас?", c: ["Търсене в Google", "ChatGPT или друг AI асистент", "Instagram или Facebook", "TikTok или YouTube", "От приятел или колега", "Друго"], x: "Затвори", s: "Изпрати", p: "Къде?", t: "Благодарим!" },
  hr: { q: "Kako ste saznali za nas?", c: ["Google pretraživanje", "ChatGPT ili drugi AI asistent", "Instagram ili Facebook", "TikTok ili YouTube", "Od prijatelja ili kolege", "Drugo"], x: "Zatvori", s: "Pošalji", p: "Gdje?", t: "Hvala!" },
  sl: { q: "Kako ste izvedeli za nas?", c: ["Iskanje v Googlu", "ChatGPT ali drug pomočnik UI", "Instagram ali Facebook", "TikTok ali YouTube", "Od prijatelja ali sodelavca", "Drugo"], x: "Zapri", s: "Pošlji", p: "Kje?", t: "Hvala!" },
  lt: { q: "Kaip apie mus sužinojote?", c: ["Google paieška", "ChatGPT ar kitas DI asistentas", "Instagram ar Facebook", "TikTok ar YouTube", "Iš draugo ar kolegos", "Kita"], x: "Uždaryti", s: "Siųsti", p: "Kur?", t: "Ačiū!" },
  lv: { q: "Kā jūs uzzinājāt par mums?", c: ["Google meklēšana", "ChatGPT vai cits MI asistents", "Instagram vai Facebook", "TikTok vai YouTube", "No drauga vai kolēģa", "Cits"], x: "Aizvērt", s: "Sūtīt", p: "Kur?", t: "Paldies!" },
  et: { q: "Kuidas te meist kuulsite?", c: ["Google'i otsing", "ChatGPT või muu tehisaru assistent", "Instagram või Facebook", "TikTok või YouTube", "Sõbralt või kolleegilt", "Muu"], x: "Sulge", s: "Saada", p: "Kus?", t: "Aitäh!" },
  tr: { q: "Bizi nereden duydunuz?", c: ["Google araması", "ChatGPT veya başka bir yapay zekâ asistanı", "Instagram veya Facebook", "TikTok veya YouTube", "Bir arkadaş veya iş arkadaşı", "Diğer"], x: "Kapat", s: "Gönder", p: "Nereden?", t: "Teşekkürler!" },
  ja: { q: "当サイトを何で知りましたか？", c: ["Google検索", "ChatGPTなどのAIアシスタント", "InstagramまたはFacebook", "TikTokまたはYouTube", "友人・同僚の紹介", "その他"], x: "閉じる", s: "送信", p: "どこで？", t: "ありがとうございました！" },
  ko: { q: "저희를 어떻게 알게 되셨나요?", c: ["Google 검색", "ChatGPT 또는 다른 AI 어시스턴트", "Instagram 또는 Facebook", "TikTok 또는 YouTube", "친구나 동료", "기타"], x: "닫기", s: "보내기", p: "어디서요?", t: "감사합니다!" },
  zh: { q: "您是如何了解到我们的？", c: ["Google 搜索", "ChatGPT 或其他 AI 助手", "Instagram 或 Facebook", "TikTok 或 YouTube", "朋友或同事推荐", "其他"], x: "关闭", s: "发送", p: "在哪里？", t: "谢谢！" },
  ar: { q: "كيف عرفت عنا؟", c: ["بحث Google", "ChatGPT أو مساعد ذكاء اصطناعي آخر", "Instagram أو Facebook", "TikTok أو YouTube", "صديق أو زميل", "غير ذلك"], x: "إغلاق", s: "إرسال", p: "أين؟", t: "شكرًا لك!" },
  he: { q: "איך שמעת עלינו?", c: ["חיפוש ב-Google", "ChatGPT או עוזר AI אחר", "Instagram או Facebook", "TikTok או YouTube", "חבר או עמית", "אחר"], x: "סגירה", s: "שליחה", p: "איפה?", t: "תודה!" },
};

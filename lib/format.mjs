// Lecture et réécriture d'un questionnaire au format de la skill /to-questionnaire
// (mattpocock/skills) : # titre, texte d'en-tête, ## thèmes, ### questions, réponse sous « > ».
//
// Deux ajouts, qui laissent le fichier lisible comme un document ordinaire :
//   - [ ] choix      → cases à cocher sous la question (plusieurs réponses possibles)
//   - ( ) choix      → choix unique : une seule réponse possible
//   ![légende](f.png) → image affichée avec la question
//
// Un « ## » sans « ### » mais avec une ligne « > » est lui-même une question (le
// « Anything else? » final du gabarit) ; sans « > », c'est un bloc de texte (Context…).

const RE_CHOIX = /^\s*[-*]\s+(\[[ xX]\]|\([ xX]\))\s+(.+?)\s*$/;
const RE_IMAGE = /^\s*!\[([^\]]*)\]\(([^)\s]+)\)\s*$/;
const RE_POURQUOI = /^\s*_(?:Why this matters|Pourquoi cette question|Pourquoi c'est important)\s*:\s*(.+?)_\s*$/i;
const RE_REPONSE = /^\s*>/;

// Libellés du gabarit (en anglais dans la skill) affichés en français.
const TRADUCTIONS = [
  [/\*\*Purpose:\*\*/g, '**Objet :**'],
  [/\*\*From:\*\*/g, '**De :**'],
  [/\*\*To:\*\*/g, '**Pour :**'],
  [/\*\*How your answers will be used:\*\*/g, '**Utilisation de vos réponses :**'],
];
const TITRES = { 'context': 'Contexte', 'how to answer': 'Comment répondre', 'anything else?': 'Autre chose ?' };

export function traduire(texte) {
  return TRADUCTIONS.reduce((t, [re, fr]) => t.replace(re, fr), texte);
}
function titreFr(titre) {
  return TITRES[titre.trim().toLowerCase()] ?? titre.trim();
}

/** Nom de fichier d'image accepté : simple, sans dossier ni remontée. */
export function nomImageValide(nom) {
  return /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,120}\.(png|jpe?g|webp|gif)$/iu.test(nom) && !nom.includes('..');
}

/**
 * Découpe le fichier. Renvoie { titre, blocs, questions } ; chaque question porte les
 * numéros de lignes utiles à la réécriture (debut, fin exclue).
 */
export function lire(md) {
  const lignes = md.replace(/\r\n?/g, '\n').split('\n');
  let titre = '';
  const sections = []; // { niveau: 1|2|3, titre, debut, fin }
  let courante = { niveau: 0, titre: '', debut: 0 };
  lignes.forEach((l, i) => {
    const m = /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(l);
    if (!m) return;
    courante.fin = i;
    sections.push(courante);
    courante = { niveau: m[1].length, titre: m[2], debut: i + 1 };
    if (m[1].length === 1 && !titre) titre = m[2];
  });
  courante.fin = lignes.length;
  sections.push(courante);

  const blocs = [];
  const questions = [];
  const contenu = (s) => lignes.slice(s.debut, s.fin);

  for (let k = 0; k < sections.length; k++) {
    const s = sections[k];
    if (s.niveau === 0 || s.niveau === 1) {
      const texte = contenu(s).join('\n').trim();
      if (texte) blocs.push({ type: 'texte', md: traduire(texte) });
      continue;
    }
    if (s.niveau === 2) {
      const aDesQuestions = sections[k + 1]?.niveau === 3;
      if (aDesQuestions) {
        blocs.push({ type: 'theme', titre: titreFr(s.titre) });
        const intro = contenu(s).join('\n').trim();
        if (intro) blocs.push({ type: 'texte', md: traduire(intro) });
      } else if (contenu(s).some((l) => RE_REPONSE.test(l))) {
        const q = question(s, titreFr(s.titre), contenu(s), questions.length + 1);
        questions.push(q); blocs.push({ type: 'question', id: q.id });
      } else {
        blocs.push({ type: 'section', titre: titreFr(s.titre), md: traduire(contenu(s).join('\n').trim()) });
      }
      continue;
    }
    const q = question(s, s.titre.trim(), contenu(s), questions.length + 1);
    questions.push(q); blocs.push({ type: 'question', id: q.id });
  }
  return { titre: titre.trim(), blocs, questions };
}

function question(s, titre, lignesQ, rang) {
  const q = { id: `q${rang}`, titre, pourquoi: null, description: '', choix: [], unique: false, images: [], debut: s.debut, fin: s.fin };
  const desc = [];
  for (const l of lignesQ) {
    let m;
    if ((m = RE_POURQUOI.exec(l))) q.pourquoi = m[1];
    else if ((m = RE_CHOIX.exec(l))) { q.choix.push(m[2]); if (m[1][0] === '(') q.unique = true; }
    else if ((m = RE_IMAGE.exec(l))) q.images.push({ legende: m[1], fichier: decodeURI(m[2]) });
    else if (RE_REPONSE.test(l)) { /* emplacement de la réponse */ }
    else desc.push(l);
  }
  q.description = desc.join('\n').trim();
  return q;
}

/** Ce que voit le client : sans numéros de lignes. */
export function versClient(doc) {
  return {
    titre: doc.titre,
    blocs: doc.blocs,
    questions: doc.questions.map(({ id, titre, pourquoi, description, choix, unique, images }) =>
      ({ id, titre, pourquoi, description, choix, unique, images: images.map((i) => ({ legende: i.legende, fichier: i.fichier })) })),
  };
}

export function estRepondue(r) {
  return Boolean(r && ((r.texte && r.texte.trim()) || r.choix?.length || (r.autre && r.autre.trim()) || r.statut));
}

/**
 * Réécrit le Markdown d'origine avec les réponses : cases cochées, et le bloc « > »
 * de chaque question remplacé par la réponse (ajouté en fin de question s'il manque).
 */
export function ecrireReponses(md, reponses) {
  const doc = lire(md);
  const lignes = md.replace(/\r\n?/g, '\n').split('\n');
  for (const q of [...doc.questions].reverse()) {
    const r = reponses[q.id] ?? {};
    for (let i = q.debut; i < q.fin; i++) {
      const m = RE_CHOIX.exec(lignes[i]);
      if (m) {
        const coche = r.choix?.includes(m[2]) ? 'x' : ' ';
        lignes[i] = lignes[i].replace(m[1], m[1][0] === '(' ? `(${coche})` : `[${coche}]`);
      }
    }
    const bloc = [];
    if (r.statut === 'nsp') bloc.push('> _(Je ne sais pas)_');
    if (r.statut === 'oral') bloc.push('> _(À voir de vive voix)_');
    if (r.autre?.trim()) bloc.push(...citer(`Autre : ${r.autre.trim()}`));
    if (r.texte?.trim()) bloc.push(...citer(r.texte.trim()));
    if (!bloc.length) bloc.push(r.choix?.length ? '> _(cases cochées ci-dessus)_' : '> _(sans réponse)_');

    let a = -1, b = -1;
    for (let i = q.debut; i < q.fin; i++) {
      if (RE_REPONSE.test(lignes[i])) { if (a < 0) a = i; b = i; } else if (a >= 0 && lignes[i].trim()) break;
    }
    if (a >= 0) lignes.splice(a, b - a + 1, ...bloc);
    else {
      let fin = q.fin;
      while (fin > q.debut && !lignes[fin - 1].trim()) fin--;
      lignes.splice(fin, 0, '', ...bloc);
    }
  }
  return lignes.join('\n');
}

function citer(texte) {
  return texte.split('\n').map((l) => (l.trim() ? `> ${l}` : '>'));
}

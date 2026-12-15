// Page du client : ouvre le questionnaire avec le jeton du lien (après « # », jamais envoyé
// dans l'adresse), affiche les questions, enregistre chaque réponse au fil de l'eau.
'use strict';

const $ = (sel, racine = document) => racine.querySelector(sel);
const contenu = $('#contenu');
const etatEnreg = $('[data-etat]');

const id = (location.pathname.match(/^\/q\/([a-f0-9]{16})$/) || [])[1];
const jeton = decodeURIComponent(location.hash.slice(1));

let donnees = null;          // réponse de /api/ouvrir
const reponses = {};         // id de question → réponse
const enAttente = new Map(); // id de question → minuterie
const enEchec = new Set();
let lectureSeule = false;

// Textes fixes de la page, au vouvoiement (par défaut) ou au tutoiement (option --tutoiement).
const TEXTES = {
  vous: {
    enregistre: 'Toutes vos réponses sont enregistrées',
    clos: 'Ce questionnaire est clos : vos dernières modifications n\'ont pas pu être enregistrées.',
    plusieurs: 'Cochez ce qui convient (plusieurs réponses possibles)',
    une: 'Choisissez une réponse',
    reponse: 'Votre réponse',
    merci: (d) => `Merci ! Vos réponses ont été envoyées le ${d}. Vous pouvez les relire ci-dessous.`,
    echeance: (d) => `À remplir avant le ${d}. Vos réponses sont enregistrées au fur et à mesure : vous pouvez fermer la page et revenir plus tard avec le même lien.`,
    envoyer: 'Envoyer vos réponses ?',
    vides: 'Vous pouvez les laisser vides, ou répondre « Je ne sais pas ».',
    definitif: 'Une fois envoyées, vos réponses ne pourront plus être modifiées.',
    echec: 'L\'envoi n\'a pas abouti. Vérifiez votre connexion et réessayez.',
    incomplet: 'Ouvrez le lien reçu par e-mail, en entier et sans le modifier.',
    expire: 'La date limite est passée ou le lien a été désactivé. Contactez la personne qui vous l\'a envoyé.',
    invalide: 'Ce lien ne correspond à aucun questionnaire. Vérifiez qu\'il est complet.',
  },
  tu: {
    enregistre: 'Toutes tes réponses sont enregistrées',
    clos: 'Ce questionnaire est clos : tes dernières modifications n\'ont pas pu être enregistrées.',
    plusieurs: 'Coche ce qui convient (plusieurs réponses possibles)',
    une: 'Choisis une réponse',
    reponse: 'Ta réponse',
    merci: (d) => `Merci ! Tes réponses ont été envoyées le ${d}. Tu peux les relire ci-dessous.`,
    echeance: (d) => `À remplir avant le ${d}. Tes réponses sont enregistrées au fur et à mesure : tu peux fermer la page et revenir plus tard avec le même lien.`,
    envoyer: 'Envoyer tes réponses ?',
    vides: 'Tu peux les laisser vides, ou répondre « Je ne sais pas ».',
    definitif: 'Une fois envoyées, tes réponses ne pourront plus être modifiées.',
    echec: 'L\'envoi n\'a pas abouti. Vérifie ta connexion et réessaie.',
    incomplet: 'Ouvre le lien reçu par e-mail, en entier et sans le modifier.',
    expire: 'La date limite est passée ou le lien a été désactivé. Contacte la personne qui te l\'a envoyé.',
    invalide: 'Ce lien ne correspond à aucun questionnaire. Vérifie qu\'il est complet.',
  },
};
let T = TEXTES.vous;

// ---------- utilitaires ----------
function el(nom, attrs = {}, ...enfants) {
  const n = document.createElement(nom);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v == null) continue;
    if (k === 'texte') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const e of enfants.flat()) if (e != null) n.append(e);
  return n;
}

/** Markdown limité (paragraphes, listes, gras, italique, code, liens), sans jamais passer par innerHTML. */
function md(texte) {
  const frag = document.createDocumentFragment();
  const blocs = String(texte || '').replace(/\r\n?/g, '\n').split(/\n\s*\n/);
  for (const bloc of blocs) {
    const lignes = bloc.split('\n').filter((l) => l.trim());
    if (!lignes.length) continue;
    if (lignes.every((l) => /^\s*[-*]\s+/.test(l))) {
      frag.append(el('ul', {}, lignes.map((l) => el('li', {}, enLigne(l.replace(/^\s*[-*]\s+/, ''))))));
    } else {
      frag.append(el('p', {}, enLigne(lignes.join(' '))));
    }
  }
  return frag;
}
function enLigne(t) {
  const out = [];
  const re = /\*\*(.+?)\*\*|_(.+?)_|\*(.+?)\*|`(.+?)`|\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^)\s]+)\)/g;
  let i = 0, m;
  while ((m = re.exec(t))) {
    if (m.index > i) out.push(t.slice(i, m.index));
    if (m[1]) out.push(el('strong', { texte: m[1] }));
    else if (m[2] || m[3]) out.push(el('em', { texte: m[2] || m[3] }));
    else if (m[4]) out.push(el('code', { texte: m[4] }));
    else out.push(el('a', { href: m[6], rel: 'noopener noreferrer', target: '_blank', texte: m[5] }));
    i = re.lastIndex;
  }
  if (i < t.length) out.push(t.slice(i));
  return out;
}

const dateFr = (iso) => new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(iso));
const repondue = (r) => Boolean(r && ((r.texte && r.texte.trim()) || (r.choix && r.choix.length) || (r.autre && r.autre.trim()) || r.statut));

async function api(chemin, corps) {
  const r = await fetch(chemin, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
    body: JSON.stringify({ id, jeton, ...corps }),
  });
  if (!r.ok) {
    let erreur = 'serveur';
    try { erreur = (await r.json()).erreur || erreur; } catch { /* corps vide */ }
    throw Object.assign(new Error(erreur), { code: r.status, erreur });
  }
  return r.headers.get('content-type')?.startsWith('application/json') ? r.json() : r.blob();
}

function message(titre, texte) {
  contenu.replaceChildren(el('div', { class: 'message' }, el('h1', { texte: titre }), el('p', { texte: texte })));
  contenu.focus();
}

// ---------- enregistrement ----------
function majEtat() {
  if (lectureSeule) { etatEnreg.textContent = ''; return; }
  if (enEchec.size) etatEnreg.textContent = 'Connexion perdue : nouvel essai…';
  else if (enAttente.size) etatEnreg.textContent = 'Enregistrement…';
  else etatEnreg.textContent = T.enregistre;
  etatEnreg.dataset.etat = enEchec.size ? 'echec' : enAttente.size ? 'attente' : 'ok';
  majProgression();
}

function programmer(qid, delai = 700) {
  clearTimeout(enAttente.get(qid));
  enAttente.set(qid, setTimeout(() => enregistrer(qid), delai));
  majEtat();
}

async function enregistrer(qid) {
  try {
    await api('/api/repondre', { question: qid, reponse: reponses[qid] });
    enAttente.delete(qid); enEchec.delete(qid);
  } catch (e) {
    if (e.code === 409 || e.code === 410) { enAttente.delete(qid); return verrouiller(e.erreur); }
    enEchec.add(qid);
    enAttente.set(qid, setTimeout(() => enregistrer(qid), 4000));
  }
  majEtat();
}

addEventListener('beforeunload', (e) => { if (enAttente.size) e.preventDefault(); });

function verrouiller(raison) {
  lectureSeule = true;
  document.body.classList.add('lecture-seule');
  for (const champ of contenu.querySelectorAll('input, textarea, button[data-statut]')) champ.disabled = true;
  const barre = $('.barre-fin');
  if (barre) barre.remove();
  if (raison === 'clos') contenu.prepend(el('p', { class: 'bandeau', texte: T.clos }));
  majEtat();
}

// ---------- affichage ----------
function appliquerCharte(c) {
  const racine = document.documentElement.style;
  for (const [k, v] of Object.entries(c.couleurs || {})) if (/^#[0-9a-f]{6}$/i.test(v)) racine.setProperty(`--${k}`, v);
  $('[data-marque]').textContent = c.nom || '';
  if (c.logo) {
    api('/api/fichier', { nom: c.logo }).then((b) => {
      const img = $('[data-logo]'); img.src = URL.createObjectURL(b); img.alt = c.nom || ''; img.hidden = false;
    }).catch(() => {});
  }
}

function blocQuestion(q, rang) {
  const r = reponses[q.id] ||= { texte: '', choix: [], autre: '', statut: null };
  const changer = () => { carte.classList.toggle('faite', repondue(r)); programmer(q.id); };

  const carte = el('section', { class: 'question', id: q.id, 'aria-labelledby': `${q.id}-t` });
  carte.append(el('h3', { id: `${q.id}-t` }, el('span', { class: 'rang', texte: `${rang}` }), q.titre));
  if (q.pourquoi) carte.append(el('p', { class: 'pourquoi' }, el('span', { texte: 'Pourquoi cette question : ' }), ...enLigne(q.pourquoi)));
  if (q.description) carte.append(el('div', { class: 'description' }, md(q.description)));

  for (const image of q.images) {
    const fig = el('figure', {}, el('div', { class: 'image-attente', texte: 'Image en cours de chargement…' }));
    if (image.legende) fig.append(el('figcaption', { texte: image.legende }));
    api('/api/fichier', { nom: image.fichier }).then((b) => {
      const url = URL.createObjectURL(b);
      fig.firstChild.replaceWith(el('a', { href: url, target: '_blank', rel: 'noopener', title: 'Ouvrir en grand' },
        el('img', { src: url, alt: image.legende || '' })));
    }).catch(() => { fig.firstChild.textContent = 'Image indisponible.'; });
    carte.append(fig);
  }

  if (q.choix.length) {
    const groupe = el('fieldset', { class: 'choix' }, el('legend', { texte: q.unique ? T.une : T.plusieurs }));
    q.choix.forEach((c, i) => {
      const cid = `${q.id}-c${i}`;
      groupe.append(el('div', { class: 'case' },
        el('input', { type: q.unique ? 'radio' : 'checkbox', name: q.unique ? `${q.id}-choix` : null, id: cid, checked: r.choix.includes(c), onchange: (e) => {
          if (q.unique) r.choix = e.target.checked ? [c] : [];
          else r.choix = e.target.checked ? [...r.choix, c] : r.choix.filter((x) => x !== c);
          changer();
        } }),
        el('label', { for: cid, texte: c })));
    });
    const aid = `${q.id}-autre`;
    groupe.append(el('div', { class: 'autre' }, el('label', { for: aid, texte: 'Autre :' }),
      el('input', { type: 'text', id: aid, value: r.autre, maxlength: 2000, oninput: (e) => { r.autre = e.target.value; changer(); } })));
    carte.append(groupe);
  }

  const tid = `${q.id}-r`;
  const zone = el('textarea', { id: tid, rows: 3, maxlength: 10000, oninput: (e) => { r.texte = e.target.value; changer(); } });
  zone.value = r.texte;
  carte.append(el('label', { class: 'etiquette', for: tid, texte: q.choix.length ? 'Un commentaire ?' : T.reponse }), zone);

  const statuts = el('div', { class: 'statuts', role: 'group', 'aria-label': 'Autres réponses possibles' });
  for (const [v, libelle] of [['nsp', 'Je ne sais pas'], ['oral', 'On en parle de vive voix']]) {
    statuts.append(el('button', { type: 'button', class: 'statut', 'data-statut': v, 'aria-pressed': String(r.statut === v), texte: libelle, onclick: () => {
      r.statut = r.statut === v ? null : v;
      for (const b of statuts.children) b.setAttribute('aria-pressed', String(b.dataset.statut === r.statut));
      changer();
    } }));
  }
  carte.append(statuts);
  carte.classList.toggle('faite', repondue(r));
  return carte;
}

function majProgression() {
  const p = $('[data-progression]');
  if (!p || !donnees) return;
  const total = donnees.questionnaire.questions.length;
  const faites = donnees.questionnaire.questions.filter((q) => repondue(reponses[q.id])).length;
  p.textContent = `${faites} question${faites > 1 ? 's' : ''} sur ${total} avec une réponse`;
}

function afficher() {
  const { questionnaire: qn, etat, expire, termineLe } = donnees;
  document.title = qn.titre || 'Questionnaire';
  const parId = Object.fromEntries(qn.questions.map((q, i) => [q.id, [q, i + 1]]));
  const corps = [el('h1', { texte: qn.titre })];

  if (etat === 'termine') {
    corps.push(el('p', { class: 'bandeau merci' }, T.merci(dateFr(termineLe))));
  } else {
    corps.push(el('p', { class: 'echeance', texte: T.echeance(dateFr(expire)) }));
  }

  for (const b of qn.blocs) {
    if (b.type === 'texte') corps.push(el('div', { class: 'texte' }, md(b.md)));
    else if (b.type === 'section') corps.push(el('section', { class: 'section' }, el('h2', { texte: b.titre }), md(b.md)));
    else if (b.type === 'theme') corps.push(el('h2', { class: 'theme', texte: b.titre }));
    else if (b.type === 'question') corps.push(blocQuestion(...parId[b.id]));
  }

  if (etat === 'ouvert') {
    corps.push(el('div', { class: 'barre-fin' },
      el('p', { 'data-progression': true }),
      el('button', { type: 'button', class: 'principal', texte: 'J\'ai terminé', onclick: confirmerFin })));
  }
  contenu.replaceChildren(...corps);
  if (etat !== 'ouvert') verrouiller();
  majEtat();
}

function confirmerFin() {
  const qs = donnees.questionnaire.questions;
  const sans = qs.filter((q) => !repondue(reponses[q.id]));
  const dlg = el('dialog', { class: 'confirmation', 'aria-labelledby': 'dlg-t' },
    el('h2', { id: 'dlg-t', texte: T.envoyer }),
    sans.length
      ? el('div', {}, el('p', { texte: `${sans.length} question${sans.length > 1 ? 's restent' : ' reste'} sans réponse :` }),
        el('ul', {}, sans.map((q) => el('li', {}, el('a', { href: `#${q.id}`, texte: q.titre, onclick: (e) => {
          e.preventDefault(); dlg.close(); $(`#${q.id}`).scrollIntoView({ behavior: 'smooth', block: 'start' }); $(`#${q.id} textarea`)?.focus({ preventScroll: true });
        } })))),
        el('p', { texte: T.vides }))
      : el('p', { texte: 'Toutes les questions ont une réponse.' }),
    el('p', { texte: T.definitif }),
    el('div', { class: 'actions' },
      el('button', { type: 'button', texte: 'Revenir aux questions', onclick: () => dlg.close() }),
      el('button', { type: 'button', class: 'principal', texte: 'Envoyer mes réponses', onclick: async (e) => {
        e.target.disabled = true;
        try {
          for (const [qid, t] of enAttente) { clearTimeout(t); await enregistrer(qid); }
          if (enEchec.size) throw new Error('echec');
          const r = await api('/api/terminer', {});
          dlg.close();
          donnees.etat = 'termine'; donnees.termineLe = r.termineLe;
          afficher(); window.scrollTo(0, 0); contenu.focus();
        } catch {
          e.target.disabled = false;
          dlg.querySelector('.erreur')?.remove();
          dlg.querySelector('.actions').before(el('p', { class: 'erreur', role: 'alert', texte: T.echec }));
        }
      } })));
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}

// ---------- démarrage ----------
async function demarrer() {
  if (!id || !jeton) return message('Lien incomplet', T.incomplet);
  try {
    donnees = await api('/api/ouvrir', {});
  } catch (e) {
    if (e.code === 410) return message('Questionnaire clos', T.expire);
    if (e.code === 429) return message('Trop de tentatives', 'Réessayez dans quelques minutes.');
    if (e.code === 404) return message('Lien invalide', T.invalide);
    return message('Questionnaire indisponible', 'Le serveur ne répond pas. Réessayez dans un moment.');
  }
  if (donnees.tutoiement) T = TEXTES.tu;
  Object.assign(reponses, donnees.reponses);
  appliquerCharte(donnees.charte);
  afficher();
}
demarrer();

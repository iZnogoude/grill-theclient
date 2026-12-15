import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { lire, ecrireReponses, versClient, estRepondue, nomImageValide } from '../lib/format.mjs';

const md = readFileSync(new URL('../exemples/exemple.md', import.meta.url), 'utf8');

test('lit le titre, les thèmes et les questions du gabarit', () => {
  const doc = lire(md);
  assert.equal(doc.titre, 'Votre futur site : quelques précisions');
  assert.deepEqual(doc.questions.map((q) => q.titre), [
    "Quelle image voulez-vous en page d'accueil ?",
    "Faut-il une animation à l'ouverture du site ?",
    "Vos horaires d'ouverture ?",
    'Autre chose ?',
  ]);
  assert.deepEqual(doc.blocs.filter((b) => b.type === 'theme').map((b) => b.titre), ['Accueil', 'Contact']);
  assert.deepEqual(doc.blocs.filter((b) => b.type === 'section').map((b) => b.titre), ['Contexte', 'Comment répondre']);
});

test("traduit les libellés d'en-tête du gabarit", () => {
  const texte = lire(md).blocs[0].md;
  assert.match(texte, /\*\*Objet :\*\*/);
  assert.match(texte, /\*\*Utilisation de vos réponses :\*\*/);
  assert.doesNotMatch(texte, /Purpose/);
});

test('reconnaît le « pourquoi », les choix et les images', () => {
  const q = lire(md).questions[0];
  assert.equal(q.pourquoi, 'c\'est la première chose que verront vos visiteurs.');
  assert.deepEqual(q.choix, ['La photo de la façade', 'Le dessin en perspective']);
  assert.deepEqual(q.images, [{ legende: 'La maquette actuelle', fichier: 'maquette.png', }]);
  assert.equal(q.description, '');
});

test('la version client ne porte pas les numéros de lignes', () => {
  const c = versClient(lire(md));
  assert.equal(c.questions[0].debut, undefined);
  assert.equal(c.questions.length, 4);
});

test('réécrit le fichier avec les réponses, cases cochées comprises', () => {
  const sortie = ecrireReponses(md, {
    q1: { choix: ['Le dessin en perspective'], texte: 'Plutôt le dessin.\nMais en couleur.' },
    q2: { statut: 'oral' },
    q4: { autre: 'Rien', statut: 'nsp' },
  });
  assert.match(sortie, /- \[ \] La photo de la façade/);
  assert.match(sortie, /- \[x\] Le dessin en perspective/);
  assert.match(sortie, /> Plutôt le dessin\.\n> Mais en couleur\./);
  assert.match(sortie, /> _\(À voir de vive voix\)_/);
  assert.match(sortie, /### Vos horaires d'ouverture \?\n\n> _\(sans réponse\)_/);
  assert.match(sortie, /> _\(Je ne sais pas\)_\n> Autre : Rien/);
  // relu, le fichier garde les mêmes questions
  assert.equal(lire(sortie).questions.length, 4);
});

test('une question sans emplacement « > » reçoit sa réponse en fin de question', () => {
  const sortie = ecrireReponses('# T\n\n## A\n\n### Question ?\n\nPrécision.\n\n### Suite ?\n\n>\n', { q1: { texte: 'Oui' } });
  assert.match(sortie, /Précision\.\n\n> Oui\n\n### Suite/);
});

test('estRepondue', () => {
  assert.equal(estRepondue({}), false);
  assert.equal(estRepondue({ texte: '  ' }), false);
  assert.equal(estRepondue({ statut: 'nsp' }), true);
  assert.equal(estRepondue({ choix: ['a'] }), true);
});

test('noms de fichiers d\'image', () => {
  assert.equal(nomImageValide('Diapo 04.png'), true);
  assert.equal(nomImageValide('../secret.png'), false);
  assert.equal(nomImageValide('a/b.png'), false);
  assert.equal(nomImageValide('image.svg'), false);
});

test('une question à cases cochées sans commentaire n\'est pas marquée « sans réponse »', () => {
  const sortie = ecrireReponses(md, { q1: { choix: ['La photo de la façade'] } });
  const q1 = sortie.split('### Faut-il')[0];
  assert.match(q1, /- \[x\] La photo de la façade/);
  assert.match(q1, /> _\(cases cochées ci-dessus\)_/);
  assert.doesNotMatch(q1, /sans réponse/);
});

test('« ( ) » annonce une question à choix unique, « [ ] » à choix multiples', () => {
  const [q1, q2] = lire(md).questions;
  assert.equal(q1.unique, false);
  assert.equal(q2.unique, true);
  assert.deepEqual(q2.choix, ['Oui, discrète', 'Non']);
  assert.equal(versClient(lire(md)).questions[1].unique, true);
});

test('réécrit le choix unique retenu avec « (x) »', () => {
  const sortie = ecrireReponses(md, { q2: { choix: ['Non'] } });
  assert.match(sortie, /- \( \) Oui, discrète\n- \(x\) Non\n\n> _\(cases cochées ci-dessus\)_/);
  assert.deepEqual(lire(sortie).questions[1].choix, ['Oui, discrète', 'Non']);
});

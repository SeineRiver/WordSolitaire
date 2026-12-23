import fs from 'node:fs';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CardFace, labelSizeClass, resolveCardVisual } from '../app/card-face.mjs';

const { categories } = JSON.parse(fs.readFileSync(new URL('../content/categories.json', import.meta.url)));
const { themes } = JSON.parse(fs.readFileSync(new URL('../content/themes.json', import.meta.url)));
const visualCategories = categories.filter(category => ['image', 'icon'].includes(category.visual?.kind));

function card(category, label, isCategory) {
  const visual = resolveCardVisual(category, label, isCategory);

  return h('figure', { className: 'preview-card', key: label },
    h('div', {
      className: `word-card ${isCategory ? 'category' : 'word'} uncovered full ${labelSizeClass(label)}`,
      role: 'img',
      'aria-label': label,
    }, h(CardFace, { visual, category: isCategory, relativeAssets: true })),
    !isCategory && h('figcaption', null, label),
  );
}

const gallery = h('main', { className: 'game-canvas preview-canvas theme-default' },
  h('h1', null, 'Visual Card Preview'),
  h('label', null, 'Theme ', h('select', { id: 'preview-theme' },
    themes.map(theme => h('option', { value: theme.id, key: theme.id }, theme.name)))),
  visualCategories.map(category => h('section', { key: category.id },
    h('h2', null, category.name),
    h('div', { className: 'preview-cards' },
      card(category, category.name, true),
      ...category.words.map(word => card(category, word, false))),
  )),
);

const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Visual Card Preview</title>
  <link rel="stylesheet" href="./game.css">
  <style>
    .preview-canvas { width: min(75rem, 100%); margin-inline: auto; }
    .preview-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(4.5rem, 1fr)); gap: .75rem; }
    .preview-card { margin: 0; min-width: 0; }
    .preview-card .word-card { position: relative; inset: auto; }
    .preview-card figcaption { margin-top: .35rem; text-align: center; font-size: .8125rem; overflow-wrap: anywhere; }
  </style>
</head>
<body>
${renderToStaticMarkup(gallery)}
<script>
  document.querySelector('#preview-theme').addEventListener('change', event => {
    document.querySelector('main').className = 'game-canvas preview-canvas theme-' + event.target.value;
  });
</script>
</body>
</html>
`;

fs.writeFileSync(new URL('../public/visual-preview.html', import.meta.url), html);
console.log(`Generated ${visualCategories.length} categories and ${visualCategories.reduce((total, category) => total + category.words.length + 1, 0)} cards.`);

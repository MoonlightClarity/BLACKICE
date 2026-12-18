// The Draw tab's built-in prompt templates. Each choice is a plain name the user
// can pick and the precise wording a model draws better from.
//
// The ontology follows what people actually ask image models for:
// - Templates are use families, ordered by how often people ask for them in
//   public prompt logs (DiffusionDB, Midjourney, Civitai) and Google's 2026
//   study of 2.1M Nano Banana conversations: people and characters first, then
//   scenes, social/sticker art, products, posters with exact text, logos,
//   spaces, explanatory visuals, comics, patterns and game/UI assets.
// - Fields are the modifiers people add to a subject, in the order guides
//   recommend: medium/style, framing and camera, lighting, mood, colour,
//   format and size, detail, background, exact text, and what to leave out.
// - "Revise:" templates cover the edits people make between attempts
//   (change one part, restyle, reframe, add detail); they show while a drawing
//   is open. "Draw:" templates show for a new drawing.
const choice = pairs => pairs.map(([label, text]) => ({ label, text }));

const STYLE = { key: 'style', label: 'Style & medium', options: choice([
  ['Photographic', 'Photographic realism: physically plausible light, materials with reflection and roughness, depth of field, atmosphere and subtle film grain.'],
  ['Cinematic still', 'Cinematic film still: widescreen composition, motivated practical light, shallow depth of field, colour-graded shadows and highlights.'],
  ['Concept art', 'Digital painting in a concept-art manner: painterly edges, atmospheric perspective, strong value design and a clear focal contrast.'],
  ['Anime', 'Anime style: clean confident lineart, expressive eyes, cel shading with two tones per form, bright saturated colour and crisp highlights.'],
  ['3D render', 'Stylised 3D render look: rounded forms, soft global illumination, ambient occlusion in creases, gentle subsurface glow on skin and plastic.'],
  ['Flat vector', 'Flat vector illustration: clean shapes, a few value steps per form, crisp edges, no texture noise.'],
  ['Cel shaded', 'Cel shading: confident outlines with varied weight, two or three hard-edged tones per form, sharp highlights, hue-shifted shadows.'],
  ['Painterly', 'Painterly rendering: soft and hard edges mixed, layered gradients, visible brush-like shape variation and texture.'],
  ['Watercolour', 'Watercolour: transparent layered washes with soft blooms and hard dried edges, the white paper left as the lightest value.'],
  ['Oil painting', 'Oil painting: thick directional strokes, rich mixed colour, impasto highlights and a warm toned ground showing through.'],
  ['Children\'s book', 'Children\'s book illustration: soft friendly shapes, warm textured fills, gentle outlines and simple readable staging.'],
  ['Pencil sketch', 'Graphite sketch: loose construction lines, hatching and smudged tone, the paper showing through.'],
  ['Line art', 'Line art: pure linework with deliberate weight variation and hatching for value, no fills beyond the paper.'],
  ['Pixel art', 'Pixel art: a strict grid of square cells drawn as rects, a limited palette, no anti-aliasing and clean one-pixel outlines.'],
  ['Low poly', 'Low poly: faceted triangular planes, each one flat tone, form read through the value of each facet.'],
  ['Isometric', 'True isometric projection (30 degree axes), consistent three-face lighting, precise shared-corner alignment.'],
  ['2.5D', '2.5D: layered depth with parallax-ready planes, consistent light direction, thin bevels and grounding shadows that give volume.'],
  ['Paper cut', 'Layered paper cut: stacked flat paper layers with soft shadows between them and a faint paper texture.'],
  ['Vintage print', 'Vintage print: a few spot colours, halftone dot texture, slight misregistration and an aged paper tone.']]) };

const SHOT = { key: 'viewpoint', label: 'Framing & camera', options: choice([
  ['Eye level', 'Eye-level view with a clear horizon.'],
  ['Close-up', 'Close-up framing that shows surface detail.'],
  ['Macro', 'Extreme close-up, macro lens look: tiny details large, very shallow focus.'],
  ['Medium shot', 'Medium shot: subject from the waist up with some surroundings.'],
  ['Wide', 'Wide establishing shot with foreground, middle ground and distance.'],
  ['Low angle', 'Low angle looking up, so the subject towers.'],
  ['From above', 'High angle looking down.'],
  ['Aerial', 'Aerial bird\'s-eye view from high above, ground patterns readable.'],
  ['Over the shoulder', 'Over-the-shoulder view, a figure in the near foreground framing the subject.'],
  ['Side on', 'Strict side view, orthographic.'],
  ['Symmetrical', 'Centred, symmetrical composition with the subject on the middle axis.'],
  ['Portrait lens', '85mm portrait-lens look: subject sharp, background softly blurred, flattering compression.'],
  ['Wide-angle lens', 'Wide-angle lens look: exaggerated depth, strong converging lines, close foreground.']]) };

const LIGHT = { key: 'lighting', label: 'Lighting', options: choice([
  ['Golden hour', 'Low warm key light, long soft shadows, cool fill from the sky, rim light on edges.'],
  ['Blue hour', 'Blue hour: deep blue ambient sky just after sunset, warm artificial lights starting to glow.'],
  ['Overcast', 'Soft diffuse light from above, gentle gradients, shadows only where forms touch.'],
  ['Window light', 'Soft directional window light from one side, gentle falloff into shadow.'],
  ['Studio', 'Studio three-point lighting: key, fill and rim against a controlled backdrop.'],
  ['Softbox', 'Large softbox key: even, wraparound light, smooth highlights and a soft contact shadow.'],
  ['Backlit', 'Backlit: the light source behind the subject, a glowing rim and a darker front.'],
  ['Cinematic', 'Cinematic lighting: high contrast, warm key against cool shadows, haze catching the light.'],
  ['Neon', 'Neon night: saturated magenta and cyan sources, reflections on wet surfaces, deep shadows.'],
  ['Night', 'Night: dark values, one or two motivated light sources with glow and falloff, cool ambient.'],
  ['Candlelight', 'Candle or firelight: small warm flickering sources, steep falloff, faces lit from below.'],
  ['Dramatic', 'Hard single key light, deep shadows, high contrast, light shafts where the air is hazy.'],
  ['Flat even', 'Flat, even light with no strong shadows, for clarity.']]) };

const MOOD = { key: 'mood', label: 'Mood', options: choice([
  ['Serene', 'Serene and calm: soft contrast, gentle horizontals, unhurried space.'],
  ['Cozy', 'Cozy and warm: close framing, soft warm light, inviting textures.'],
  ['Epic', 'Epic: vast scale, small figures against grand forms, sweeping depth.'],
  ['Dramatic', 'Dramatic: strong contrast, tension in the poses and the diagonals.'],
  ['Moody', 'Moody: low key, muted colour, atmosphere and haze.'],
  ['Mysterious', 'Mysterious: much left in shadow, partial reveals, a single point of light.'],
  ['Eerie', 'Eerie: unsettling stillness, cold light, slightly wrong proportions of space.'],
  ['Whimsical', 'Whimsical: playful exaggeration, bouncy shapes, surprising details.'],
  ['Joyful', 'Joyful: bright light, lively gestures, open upward shapes.'],
  ['Nostalgic', 'Nostalgic: softened faded colour, warm haze, period details.'],
  ['Romantic', 'Romantic: soft glow, warm pinks and golds, closeness between figures.'],
  ['Melancholic', 'Melancholic: cool muted tones, solitary figures, empty space.'],
  ['Energetic', 'Energetic: motion lines, dynamic diagonals, bold colour.']]) };

const PALETTE = { key: 'palette', label: 'Colour', options: choice([
  ['Warm', 'Warm palette of ambers, rusts and creams with a cool accent.'], ['Cool', 'Cool palette of blues and teals with a warm accent.'],
  ['Muted', 'Muted, low-saturation palette with close values and one accent.'], ['Vivid', 'Saturated, high-energy palette with clear value separation.'],
  ['Pastel', 'Soft pastel palette: light, low-saturation tints with gentle contrast.'], ['Earthy', 'Earth tones: ochres, olive greens, browns and terracotta.'],
  ['Neon', 'Neon palette: electric magenta, cyan and lime against near black.'], ['Black and gold', 'Black and gold: deep blacks with metallic gold accents.'],
  ['Monochrome', 'Monochrome: value only, full range from near black to white.'], ['Limited', 'Limited palette of no more than five colours plus their tints.']]) };

const FORMAT = { key: 'format', label: 'Format & size', options: choice([
  ['Square', 'Square canvas, 1:1 (viewBox 0 0 1024 1024).'],
  ['Portrait 4:5', 'Portrait canvas, 4:5 (viewBox 0 0 1080 1350).'],
  ['Tall 9:16', 'Tall phone canvas, 9:16 (viewBox 0 0 1080 1920); keep key content out of the top and bottom 250 px.'],
  ['Landscape 16:9', 'Landscape canvas, 16:9 (viewBox 0 0 1920 1080).'],
  ['Cinematic 21:9', 'Ultra-wide cinematic canvas, 21:9 (viewBox 0 0 2520 1080).'],
  ['Print A4', 'A4 portrait print proportions (viewBox 0 0 2100 2970) with a safe margin of 100 units.'],
  ['Banner 3:1', 'Wide banner, 3:1 (viewBox 0 0 1500 500), content centred for cropping.']]) };

const DETAIL = { key: 'detail', label: 'Detail', options: choice([
  ['Simple', 'Economical: every shape earns its place.'],
  ['Rich', 'Rich detail: aim for over 1,000 lines of SVG, with secondary and tertiary detail on every part.'],
  ['Very rich', 'Very high detail: aim for over 5,000 lines of SVG, built up in several passes, with texture, wear and small incidents that reward zooming in.'],
  ['Maximum', 'As detailed as the subject can carry: tens of thousands of lines, built part by part over many passes.']]) };

const BACKDROP = { key: 'background', label: 'Background', options: choice([
  ['Full scene', 'A complete environment behind the subject.'], ['White', 'Plain white background with a soft contact shadow.'],
  ['Simple backdrop', 'A simple gradient backdrop with a contact shadow.'], ['Transparent', 'Transparent background, subject only.']]) };

const TEXT = { key: 'text', label: 'Exact text', hint: 'Words that must appear, spelled exactly' };
const AVOID = { key: 'avoid', label: 'Leave out', hint: 'Anything that must not appear' };
const pick = (field, labels, overrides = {}) => ({ ...field, ...overrides, options: field.options.filter(option => labels.includes(option.label)) });
const textSection = ['text', 'Exact text (letter for letter; no other words)', '{{text}}'];
const avoidSection = ['avoid', 'Leave out', '{{avoid}}'];

// Sections render in field order; a section whose field is left empty drops out.
const template = (id, title, description, fields, lines, subject = { label: 'Subject', hint: 'What to draw, in your own words', heading: 'Subject' }) => ({
  id: `builtin_${id}`, title, description, revision: 1, builtin: true, deleted: false,
  fields: [{ key: 'task', label: subject.label, hint: subject.hint }, ...fields, { key: 'extra', label: 'Anything else', hint: 'Optional' }],
  sections: [{ id: 'subject', title: subject.heading, content: '{{task}}', level: 0 },
    ...lines.map(([sectionId, heading, content]) => ({ id: sectionId, title: heading, content, level: 0 })),
    { id: 'extra', title: 'Also', content: '{{extra}}', level: 0 }],
});
const lines = (...fields) => fields.map(field => [field.key, field.label, `{{${field.key}}}`]);

const CHANGE = { label: 'What to change', hint: 'The change, in your own words', heading: 'Change' };
const KEEP = ['keep', 'Keep', 'Keep everything not named above unchanged: subject, composition, style, lighting, colours and element ids. Edit the existing SVG in place rather than redrawing it.'];

export const DRAW_PROMPT_TEMPLATES = [
  template('draw_portrait', 'Draw: Person or character', 'A portrait, a character, or several people together.', [
    { key: 'framing', label: 'Framing', options: choice([
      ['Face close-up', 'Close-up of the face, eyes on the upper third line.'],
      ['Head and shoulders', 'Head-and-shoulders portrait.'],
      ['Half body', 'Half-body portrait from the waist up, hands visible.'],
      ['Full body', 'Full body, head to feet, with room around the figure.'],
      ['Character sheet', 'Character sheet: the same character from front, side and back on one canvas, identical proportions, colours and clothing.'],
      ['Group', 'A group of people interacting, each distinct in face, build and clothing.']]) },
    STYLE, LIGHT, MOOD, PALETTE, BACKDROP, FORMAT, DETAIL, AVOID],
    lines({ key: 'framing', label: 'Framing' }, STYLE, LIGHT, MOOD, PALETTE, BACKDROP, FORMAT, DETAIL).concat([avoidSection, ['use', 'Use', 'Correct anatomy and proportions, hands with five fingers, a readable expression and a natural pose.']]),
    { label: 'Who', hint: 'Who: look, age, clothing, expression, pose', heading: 'Subject' }),
  template('draw_illustration', 'Draw: Scene or illustration', 'A place, a moment or an imagined world with style, light and depth.', [STYLE, SHOT, LIGHT, MOOD, PALETTE, FORMAT, DETAIL, BACKDROP, AVOID],
    [['style', 'Style', '{{style}}'], ['view', 'Viewpoint', '{{viewpoint}}'], ['light', 'Lighting', '{{lighting}}'], ['mood', 'Mood', '{{mood}}'], ['colour', 'Colour', '{{palette}}'], ['format', 'Format', '{{format}}'], ['detail', 'Detail', '{{detail}}'], ['back', 'Background', '{{background}}'], avoidSection]),
  template('draw_sticker', 'Draw: Sticker, emoji or cartoon', 'A fun single character or object to share.', [
    { key: 'look', label: 'Look', options: choice([
      ['Kawaii', 'Kawaii: round chubby proportions, big shiny eyes, small blush marks, soft pastel shading.'],
      ['Chibi', 'Chibi: oversized head about a third of the height, tiny body, playful pose.'],
      ['Bold cartoon', 'Bold cartoon: thick confident outlines, exaggerated expression, flat bright fills.'],
      ['Emoji', 'Emoji-style glyph: simple round forms, one clear expression, readable at 32 pixels.'],
      ['Mascot', 'Mascot: friendly brand-character proportions, clear silhouette, a signature pose.'],
      ['Reaction', 'Reaction image: one strong exaggerated emotion that reads instantly.']]) },
    { key: 'outline', label: 'Border', options: choice([
      ['Die-cut white', 'Thick white die-cut border around the whole silhouette with a subtle drop shadow.'],
      ['Black outline', 'Bold black outer outline, thinner inner lines.'],
      ['No border', 'No border, clean silhouette.']]) },
    PALETTE, AVOID],
    [['look', 'Look', '{{look}}'], ['outline', 'Border', '{{outline}}'], ['colour', 'Colour', '{{palette}}'], avoidSection, ['use', 'Use', 'Transparent background, one subject centred with even padding, a clear silhouette that reads at 128 pixels. Verify with preview inspection:"asset".']]),
  template('draw_product', 'Draw: Product shot', 'A product shown for a shop listing, ad or launch.', [
    { key: 'setting', label: 'Setting', options: choice([
      ['White seamless', 'On a seamless white background with a soft contact shadow, e-commerce style.'],
      ['Colour seamless', 'On a seamless coloured backdrop that complements the product.'],
      ['Pedestal', 'Hero shot on a simple pedestal or plinth with geometric props.'],
      ['Lifestyle', 'In use in a realistic everyday setting that suggests who it is for.'],
      ['Flat lay', 'Top-down flat lay arranged with a few related props.'],
      ['Floating', 'Floating in mid-air with dynamic elements around it, such as splashes or ingredients.'],
      ['In hand', 'Held in a hand to show its real scale.']]) },
    { key: 'angle', label: 'Angle', options: choice([
      ['Front', 'Straight-on front view.'], ['Three quarter', 'Three-quarter view showing front and one side.'], ['Top down', 'Top-down view.'],
      ['Detail', 'Close detail of the material, texture or key feature.'], ['Line-up', 'Several variants or colours lined up side by side.']]) },
    pick(LIGHT, ['Studio', 'Softbox', 'Window light', 'Golden hour', 'Backlit', 'Dramatic']), PALETTE, FORMAT, DETAIL, TEXT, AVOID],
    [['setting', 'Setting', '{{setting}}'], ['angle', 'Angle', '{{angle}}'], ['light', 'Lighting', '{{lighting}}'], ['colour', 'Colour', '{{palette}}'], ['format', 'Format', '{{format}}'], ['detail', 'Detail', '{{detail}}'], textSection, avoidSection,
      ['use', 'Use', 'Keep the product\'s shape, proportions, logo placement and label faithful to the description or any reference image. Crisp edges, accurate materials (glass, metal, fabric, plastic) and no stray text.']],
    { label: 'Product', hint: 'The product: what it is, materials, colours, labels', heading: 'Product' }),
  template('draw_graphic', 'Draw: Poster, flyer or social post', 'A designed graphic whose words must be exact.', [
    TEXT, { key: 'subtext', label: 'Smaller text', hint: 'Date, place, price, call to action' },
    { key: 'format', label: 'Format', options: choice([
      ['Square post', 'Square social post, 1080 x 1080 (viewBox 0 0 1080 1080).'],
      ['Portrait post', 'Portrait social post, 1080 x 1350 (viewBox 0 0 1080 1350).'],
      ['Story', 'Story or reel cover, 1080 x 1920 (viewBox 0 0 1080 1920); keep text out of the top and bottom 250 px.'],
      ['Poster', 'Portrait poster, 2:3 (viewBox 0 0 1800 2700).'],
      ['Flyer A5', 'A5 flyer proportions (viewBox 0 0 1480 2100) with a 60 unit margin.'],
      ['Thumbnail', 'Video thumbnail, 1280 x 720 (viewBox 0 0 1280 720): huge readable words, a strong face or object.'],
      ['Banner', 'Wide header banner, 1500 x 500 (viewBox 0 0 1500 500).'],
      ['Card', 'Greeting or invitation card, 5:7 portrait (viewBox 0 0 1000 1400).']]) },
    { key: 'layout', label: 'Layout', options: choice([
      ['Headline over image', 'A full-bleed image with a large headline laid over a calm area of it.'],
      ['Split', 'Image on one half, text on the other.'],
      ['Minimal', 'Minimal: one subject, generous negative space, the text set small and precise.'],
      ['Typographic', 'Type-led: the words themselves are the main graphic.'],
      ['Grid', 'A tidy grid of items, each with a short label.'],
      ['Title band', 'An illustration with a solid title band across the top or bottom.']]) },
    { key: 'type', label: 'Lettering', options: choice([
      ['Bold sans', 'Heavy geometric sans-serif headline, tight tracking.'], ['Elegant serif', 'High-contrast elegant serif, generous spacing.'],
      ['Script', 'Flowing script lettering for the headline, plain sans for details.'], ['Retro display', 'Retro display lettering with a drop shadow or outline.'],
      ['Condensed', 'Tall condensed capitals, sporty and urgent.'], ['Hand lettered', 'Friendly hand-lettered words with slight irregularity.']]) },
    STYLE, PALETTE, AVOID],
    [textSection, ['subtext', 'Smaller text (exact)', '{{subtext}}'], ['format', 'Format', '{{format}}'], ['layout', 'Layout', '{{layout}}'], ['type', 'Lettering', '{{type}}'], ['style', 'Style', '{{style}}'], ['colour', 'Colour', '{{palette}}'], avoidSection,
      ['use', 'Use', 'Set every word as real SVG text with local font stacks (Segoe UI, Arial, Georgia, sans-serif or serif), spelled exactly as given, with a clear hierarchy: headline, then supporting text, then details. Keep text off busy areas and check preview text diagnostics for clipping or overlap.']],
    { label: 'Purpose', hint: 'What it is for: event, sale, announcement, theme', heading: 'Purpose' }),
  template('draw_logo', 'Draw: Logo or icon', 'A mark that stays clear when small.', [
    { key: 'name', label: 'Name', hint: 'Brand or product name, spelled exactly' },
    { key: 'style', label: 'Character', options: choice([['Geometric', 'Geometric construction from circles, squares and a consistent grid.'], ['Organic', 'Organic, hand-shaped curves with optical balance.'], ['Monogram', 'A monogram built from the initials.'], ['Emblem', 'An emblem or badge with a contained composition.'],
      ['Wordmark', 'A wordmark: the name itself in custom-tuned lettering, no separate symbol.'], ['Mascot', 'A simplified mascot character that works as a mark.'], ['Negative space', 'A mark with a clever second shape hidden in its negative space.']]) },
    { key: 'size', label: 'Grid & scale', options: choice([
      ['24px UI icon', '24x24 origin-aligned viewBox with live-area padding equal to stroke weight, keyline-balanced and pixel-snapped.'],
      ['32px icon', '32x32 origin-aligned viewBox with consistent stroke weight and corner radii.'],
      ['App icon / badge', '128x128 or 256x256 square mark that still reads cleanly down to 24 pixels.'],
      ['Logo + wordmark', 'Horizontal lockup pairing a simple mark with balanced typography.']]) }, PALETTE],
    [['name', 'Name (exact spelling)', '{{name}}'], ['style', 'Character', '{{style}}'], ['size', 'Grid & scale', '{{size}}'], ['colour', 'Colour', '{{palette}}'], ['use', 'Use', 'Transparent background. Must work in one colour and at 24 pixels; avoid fragile filters or hairline gaps. Verify with preview inspection:"asset".']],
    { label: 'Brand', hint: 'What the brand does and how it should feel', heading: 'Brand' }),
  template('draw_space', 'Draw: Room, building or space', 'An interior, exterior or layout of a place.', [
    { key: 'kind', label: 'Kind', options: choice([
      ['Interior', 'Interior view of a room, furnished and lived in.'], ['Exterior', 'Exterior view of the building in its surroundings.'],
      ['Floor plan', 'Top-down architectural floor plan with walls, doors, windows, furniture and room labels.'],
      ['Isometric room', 'Isometric cutaway room with two walls and the floor, like a diorama.'],
      ['Garden or yard', 'Landscape design of a garden, yard or terrace.'], ['Storefront', 'A shop or café front facing the street.']]) },
    { key: 'design', label: 'Design style', options: choice([
      ['Scandinavian', 'Scandinavian: pale wood, white walls, soft textiles, clean lines.'], ['Japandi', 'Japandi: low furniture, natural materials, muted earth tones, calm emptiness.'],
      ['Mid-century', 'Mid-century modern: tapered legs, walnut, mustard and teal accents.'], ['Industrial', 'Industrial: exposed brick, steel, concrete and Edison bulbs.'],
      ['Minimalist', 'Modern minimalist: few objects, hidden storage, monochrome surfaces.'], ['Bohemian', 'Bohemian: layered rugs, plants, rattan and pattern.'],
      ['Traditional', 'Traditional: mouldings, classic furniture, rich fabrics.'], ['Cottage', 'Cottage: rustic beams, floral fabric, cosy clutter.'],
      ['Brutalist', 'Brutalist: raw concrete masses and strong geometry.'], ['Futuristic', 'Futuristic: sweeping curves, glossy surfaces, integrated light.']]) },
    pick(SHOT, ['Eye level', 'Wide', 'Wide-angle lens', 'From above', 'Aerial', 'Symmetrical']), LIGHT, PALETTE, FORMAT, DETAIL, AVOID],
    [['kind', 'Kind', '{{kind}}'], ['design', 'Design style', '{{design}}'], ['view', 'Viewpoint', '{{viewpoint}}'], ['light', 'Lighting', '{{lighting}}'], ['colour', 'Colour', '{{palette}}'], ['format', 'Format', '{{format}}'], ['detail', 'Detail', '{{detail}}'], avoidSection,
      ['use', 'Use', 'Believable scale and perspective: consistent vanishing points, furniture at real sizes, doors about 2 m tall.']],
    { label: 'Space', hint: 'The space: purpose, size, must-have features', heading: 'Space' }),
  template('draw_diagram', 'Draw: Diagram or infographic', 'Information laid out so it can be read and understood.', [
    { key: 'style', label: 'Kind', options: choice([['Flow', 'A flow diagram with one reading direction.'], ['System', 'A system diagram grouping parts and labelling their connections.'], ['Cutaway', 'A cutaway or exploded illustration with leader lines to labels.'], ['Timeline', 'A timeline with a single scale.'],
      ['Infographic', 'An infographic: a title, a few sections each with an icon, a number or fact and a short label.'], ['Step by step', 'Numbered how-to steps, each a small picture with one line of text.'],
      ['Comparison', 'A side-by-side comparison with aligned rows for each point.'], ['Chart', 'A data chart (bar, line or pie as fits the data) with labelled axes and values from the given numbers only.'],
      ['Tree', 'A tree or org chart with one root and consistent levels.'], ['Mind map', 'A mind map radiating from one central idea.'], ['Map', 'A simple illustrated map with labelled places and a scale or compass.'],
      ['Labelled anatomy', 'A labelled anatomy of an object, plant, animal or body part.']]) },
    { key: 'facts', label: 'Facts to show', hint: 'Labels, steps, numbers or data to include' },
    { key: 'finish', label: 'Visual treatment', options: choice([
      ['Clean editorial', 'Crisp flat vector boxes, clear hierarchy, quiet grid lines and generous whitespace.'],
      ['Dark technical', 'Dark slate canvas with high-contrast labels, thin structural borders and restrained accent lines.'],
      ['Blueprint', 'Technical blueprint style with fine grid, dimension ticks and crisp vector callouts.'],
      ['Isometric schematic', 'Isometric 30-degree schematic blocks with consistent three-face shading and clean leader lines.'],
      ['Hand drawn', 'Friendly hand-drawn whiteboard look with slightly wobbly lines and marker colours.'],
      ['Textbook', 'Textbook illustration: accurate, neutral colours, numbered callouts and a key.']]) }, PALETTE, FORMAT],
    [['style', 'Kind', '{{style}}'], ['facts', 'Facts to show (exact)', '{{facts}}'], ['finish', 'Visual treatment', '{{finish}}'], ['colour', 'Colour', '{{palette}}'], ['format', 'Format', '{{format}}'], ['use', 'Use', 'Compute grid columns, rows and routing lanes first. Readable local-font labels with room around them, no crossing connectors where avoidable, accurate facts only, and a legend only if colour carries meaning.']],
    { label: 'Topic', hint: 'What it should explain', heading: 'Topic' }),
  template('draw_comic', 'Draw: Comic or storyboard', 'A story told across panels with consistent characters.', [
    { key: 'panels', label: 'Panels', options: choice([
      ['Single panel', 'A single-panel cartoon with a caption.'], ['Three-panel strip', 'A horizontal three-panel strip: setup, development, punchline.'],
      ['Four-panel strip', 'A four-panel strip read left to right.'], ['Comic page', 'A comic page of six panels in a 2 x 3 grid with varied panel sizes.'],
      ['Storyboard', 'Storyboard frames in a grid, each with a shot number and a one-line note under it.']]) },
    { key: 'text', label: 'Captions & dialogue', hint: 'Panel by panel, the exact words' },
    STYLE, MOOD, PALETTE],
    [['panels', 'Panels', '{{panels}}'], ['text', 'Captions & dialogue (exact)', '{{text}}'], ['style', 'Style', '{{style}}'], ['mood', 'Mood', '{{mood}}'], ['colour', 'Colour', '{{palette}}'],
      ['use', 'Use', 'Keep each character\'s face, hair, clothing and colours identical in every panel. Even gutters, speech balloons in reading order that never cover faces, lettering in real SVG text.']],
    { label: 'Story', hint: 'Characters and what happens', heading: 'Story' }),
  template('draw_pattern', 'Draw: Pattern, wallpaper or colouring page', 'Decorative artwork meant to fill a surface or be coloured in.', [
    { key: 'kind', label: 'Kind', options: choice([
      ['Seamless pattern', 'A seamless repeating tile: motifs that cross an edge continue on the opposite edge exactly.'],
      ['Phone wallpaper', 'Phone wallpaper (viewBox 0 0 1170 2532) with the busy area away from the clock and dock.'],
      ['Desktop wallpaper', 'Desktop wallpaper (viewBox 0 0 2560 1440) with a calm area for icons.'],
      ['Colouring page', 'Colouring page: black outlines only, closed shapes, white fills, no shading or grey.'],
      ['Mandala', 'A radially symmetrical mandala built from repeated rings of motifs.'],
      ['Border or frame', 'A decorative border or frame with an empty centre.']]) },
    STYLE, PALETTE, MOOD, DETAIL],
    [['kind', 'Kind', '{{kind}}'], ['style', 'Style', '{{style}}'], ['colour', 'Colour', '{{palette}}'], ['mood', 'Mood', '{{mood}}'], ['detail', 'Detail', '{{detail}}']],
    { label: 'Motifs', hint: 'Motifs or theme, such as lemons, waves, holidays', heading: 'Motifs' }),
  template('draw_asset', 'Draw: Game or interface asset', 'One reusable object that reads at its real size.', [STYLE, { key: 'viewpoint', label: 'Projection', options: choice([
    ['Isometric', 'Isometric projection (30 degree axes, shared corners).'], ['Side view', 'Orthographic side view, facing right.'], ['Top down', 'Top-down view.'], ['Three quarter', 'Three-quarter view.']]) }, LIGHT, PALETTE, DETAIL,
    { key: 'size', label: 'Seen at', options: choice([['Icon size', 'Must read clearly at 32 pixels; verify with asset inspection.'], ['Sprite', 'Must read clearly at 128 pixels; verify with asset inspection.'], ['Large', 'Shown large, 512 pixels or more.']]) }],
    [['style', 'Style', '{{style}}'], ['view', 'Projection', '{{viewpoint}}'], ['light', 'Lighting', '{{lighting}}'], ['colour', 'Colour', '{{palette}}'], ['detail', 'Detail', '{{detail}}'], ['size', 'Size', '{{size}}'], ['use', 'Use', 'Transparent background, centred with even padding, a clear silhouette, and parts grouped with unique ids so they can be animated or recoloured. Inspect with preview inspection:"asset".']]),
  template('draw_ui_mockup', 'Draw: UI mockup or card', 'A static screen, HUD or interface component at 1:1 scale.', [
    { key: 'viewport', label: 'Viewport', options: choice([
      ['Mobile (390px)', '390px wide mobile screen at 1:1 scale with comfortable touch targets.'],
      ['Card / widget (480px)', '480px wide standalone UI card or widget with clear visual hierarchy.'],
      ['Desktop panel (960px)', '960px wide desktop workspace panel with clean grid alignment.'],
      ['Game HUD (800px)', '800px wide game HUD overlay with crisp meters, icons and high-contrast readouts.']]) },
    { key: 'theme', label: 'Theme', options: choice([
      ['Dark UI', 'Dark charcoal interface with crisp contrast, subtle elevation borders and one clear accent.'],
      ['Light UI', 'Clean light interface with soft neutral surfaces, dark legible type and clear primary action.'],
      ['High contrast', 'High-contrast utility interface prioritizing immediate legibility and clear state cues.']]) }, PALETTE],
    [['viewport', 'Viewport', '{{viewport}}'], ['theme', 'Theme', '{{theme}}'], ['colour', 'Colour', '{{palette}}'], ['use', 'Use', 'Static mockup only. Use realistic content, local font stacks (Segoe UI, Arial, sans-serif), consistent spacing rhythm, and check preview text diagnostics for clipping or overlap.']]),
  template('draw_reference', 'Draw: From a reference image', 'Use attached images as the subject, the layout or the style.', [
    { key: 'treatment', label: 'Use the image to', options: choice([
      ['Trace to vector', 'Trace the reference into clean vector shapes, matching its outlines, proportions and colours closely.'],
      ['Restyle', 'Redraw the reference in a new style while keeping its subject, pose and composition.'],
      ['Finish a sketch', 'Turn the attached sketch into finished artwork, keeping its layout and gestures.'],
      ['Portrait from photo', 'Make an illustrated portrait or avatar of the person in the photo, keeping a recognisable likeness.'],
      ['Combine', 'Combine the attached images into one scene; say which part comes from which image.'],
      ['Style only', 'Use the reference only for its style, colours and textures; the subject comes from the text.']]) },
    STYLE, PALETTE, DETAIL, AVOID],
    [['treatment', 'Use the image to', '{{treatment}}'], ['style', 'Style', '{{style}}'], ['colour', 'Colour', '{{palette}}'], ['detail', 'Detail', '{{detail}}'], avoidSection],
    { label: 'Subject', hint: 'What to draw, and what each attached image is for', heading: 'Subject' }),

  template('revise_part', 'Revise: Change one part', 'Add, remove or replace one thing and leave the rest alone.', [
    { key: 'kind', label: 'Kind of change', options: choice([
      ['Add', 'Add the element named above so it fits the existing style, light and perspective.'],
      ['Remove', 'Remove the element named above and fill the gap so nothing looks missing.'],
      ['Replace', 'Replace the element named above with the new one, same position and scale.'],
      ['Move or resize', 'Move or resize the element named above.'],
      ['Recolour', 'Recolour only the element named above.'],
      ['Fix text', 'Correct or change the text named above, spelled exactly as given.'],
      ['Pose or expression', 'Change the pose or expression named above, keeping the same character.']]) }, AVOID],
    [['kind', 'Kind of change', '{{kind}}'], avoidSection, KEEP], CHANGE),
  template('revise_restyle', 'Revise: Restyle', 'New style, light, mood or colour for the same picture.', [STYLE, LIGHT, MOOD, PALETTE],
    [['style', 'New style', '{{style}}'], ['light', 'New lighting', '{{lighting}}'], ['mood', 'New mood', '{{mood}}'], ['colour', 'New colour', '{{palette}}'],
      ['keep', 'Keep', 'Keep the subject, composition and layout; change only the look named here.']],
    { label: 'What to change', hint: 'Optional notes on the new look', heading: 'Change' }),
  template('revise_reframe', 'Revise: Reframe or resize', 'Change the framing, canvas or viewpoint.', [
    { key: 'reframe', label: 'Reframe', options: choice([
      ['Zoom out', 'Zoom out: extend the scene beyond the current edges so it continues naturally.'],
      ['Crop tighter', 'Crop in tighter on the main subject.'],
      ['New aspect', 'Change the canvas to the format below, recomposing rather than stretching.'],
      ['New viewpoint', 'Show the same scene from a different viewpoint.'],
      ['Rebalance', 'Rebalance the composition so the focal point sits on a third and the weight is even.']]) },
    FORMAT, SHOT],
    [['reframe', 'Reframe', '{{reframe}}'], ['format', 'Format', '{{format}}'], ['view', 'Viewpoint', '{{viewpoint}}'], ['keep', 'Keep', 'Keep the subject, style and colours the same.']],
    { label: 'What to change', hint: 'Optional notes', heading: 'Change' }),
  template('revise_detail', 'Revise: More detail or polish', 'Push the finish further without changing the design.', [
    DETAIL, { key: 'focus', label: 'Focus on', options: choice([
      ['Materials', 'Textures and materials: wear, grain, reflections.'], ['Light and shadow', 'Light and shadow: cast shadows, occlusion, highlights.'],
      ['Edges', 'Edges and linework: cleaner, more varied line weight.'], ['Background', 'The background: more depth and incident.'],
      ['Faces and hands', 'Faces and hands: anatomy, expression and finish.'], ['Text and labels', 'Text and labels: alignment, spacing and legibility.']]) }],
    [['detail', 'Detail', '{{detail}}'], ['focus', 'Focus on', '{{focus}}'], KEEP],
    { label: 'What to change', hint: 'Optional notes on what needs work', heading: 'Change' }),
];

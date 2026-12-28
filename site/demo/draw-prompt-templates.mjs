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
//   recommend: medium/style, framing and camera, lighting, tone, colour,
//   format and size, detail, background, exact text, and what to leave out.
// - "Revise:" templates cover the edits people make between attempts
//   (change one part, restyle, reframe, add detail); they show while a drawing
//   is open. "Draw:" templates show for a new drawing.
// Every choice is operational: it names what is visible in the picture
// (positions, sizes, counts, colour and lightness ranges, light direction,
// edge treatment), so a preview check can confirm it. Idea words such as
// "dramatic" or "cozy" are replaced by the visual recipe they stand for.
const choice = pairs => pairs.map(([label, text]) => ({ label, text }));

const STYLE = { key: 'style', label: 'Style & medium', options: choice([
  ['Photographic', 'Photographic: smooth gradients on every surface (no flat fill larger than 5% of the canvas), cast shadows under and behind objects, specular highlights on glossy materials, background blurred with feGaussianBlur (stdDeviation 3-8) while the subject stays sharp, and a faint noise texture (feTurbulence, opacity under 0.08) over the whole image.'],
  ['Film still, widescreen', 'Film still: a 2.39:1 picture area (letterbox bars top and bottom on other canvases), the subject on a third line, shadows tinted teal (around #1f3a44) and highlights tinted orange (around #f0a868), background blurred, faint noise over the image.'],
  ['Digital painting', 'Digital painting: forms built from overlapping brush-like shapes with both soft and hard edges, distant objects lighter, bluer and less detailed than near ones, and the strongest light-dark contrast placed on the subject.'],
  ['Anime', 'Anime: dark outlines of even 2-4 px weight, eyes about a third of the face height with two white highlight dots each, two flat tones per form (lit and shadow) with a hard edge between them, saturated fills.'],
  ['3D cartoon render', '3D cartoon render: every form shaded with radial or linear gradients from a lit side to a dark side, like a rounded solid, darker occlusion where forms meet, a soft elliptical contact shadow under each object, no outlines.'],
  ['Flat vector', 'Flat vector illustration: solid fills only (no gradients or textures), two or three value steps per form drawn as separate shapes, no outlines, sharp unblurred edges.'],
  ['Cel shaded', 'Cel shading: dark outlines thicker on the shadow side (2-5 px), two or three flat tones per form with hard edges between them, shadow tones shifted toward blue or purple, small white highlight shapes.'],
  ['Brush strokes', 'Visible brush strokes: colour laid as elongated tapered stroke shapes that follow the direction of each form, colour varying inside each area instead of single flat fills, hard and soft edges mixed.'],
  ['Watercolour', 'Watercolour: semi-transparent fills (opacity 0.3-0.7) layered so overlaps darken, irregular soft edges with slightly darker rims, white paper left showing in the highlights, faint paper texture.'],
  ['Oil painting', 'Oil painting: thick tapered strokes following the form, the brightest highlights as small near-white strokes on top, a warm brown-orange ground showing in the gaps between strokes.'],
  ['Storybook', 'Storybook illustration: rounded simplified shapes, outlines in a dark colour other than black, fills with fine texture (noise or dabs), characters with heads large relative to their bodies, light to mid values only.'],
  ['Pencil sketch', 'Graphite sketch: grey strokes only on off-white paper, light construction lines left visible, shading built from parallel hatching, no colour fills.'],
  ['Line art', 'Line art: black lines only on white, line weight varying from 1 to 4 px, shading only by hatching or cross-hatching, no fills.'],
  ['Pixel art', 'Pixel art: the image built from equal square cells drawn as rects on a grid of at most 64 x 64 cells, no more than 16 colours, no anti-aliasing or gradients, one-cell dark outlines.'],
  ['Low poly', 'Low poly: every surface made of flat-filled triangles (no gradients), neighbouring triangles differing in lightness according to one light direction.'],
  ['Isometric', 'True isometric projection (30 degree axes), consistent three-face lighting, precise shared-corner alignment.'],
  ['2.5D', '2.5D: the scene split into three to six flat layers at different depths, each layer casting a soft shadow on the layer behind it, all lit from the same side.'],
  ['Paper cut', 'Layered paper cut: four to eight flat colour layers stacked, each casting a soft drop shadow on the layer below, edges slightly irregular, faint paper texture.'],
  ['Vintage print', 'Vintage print: two to four flat ink colours on an off-white (#efe6d2) background, a halftone dot pattern in the mid-tones, each colour layer offset 1-3 px from the outlines.']]) };

const SHOT = { key: 'viewpoint', label: 'Framing & camera', options: choice([
  ['Eye level', 'Camera at the subject\'s eye height: the horizon line crosses the subject at eye level, vertical lines stay vertical.'],
  ['Close-up', 'The subject fills at least 70% of the frame; its edges may be cropped by the frame.'],
  ['Macro', 'Extreme close-up: a small part of the subject fills the frame, only a thin band is sharp, everything in front of and behind it is blurred.'],
  ['Medium shot', 'The subject is visible from the waist (or middle) up and fills about half the frame height, with some surroundings on each side.'],
  ['Wide', 'The subject takes less than 20% of the frame; distinct foreground, middle ground and background bands are visible.'],
  ['Low angle', 'Camera below the subject looking up: horizon in the lower third or below the frame, vertical lines converging upward.'],
  ['From above', 'Camera above looking down at about 45 degrees: horizon in the top tenth or above the frame, vertical lines converging downward.'],
  ['Aerial', 'Steep or straight-down aerial view: no horizon, ground shapes such as roads, fields and roofs seen from above.'],
  ['Over the shoulder', 'The back of a person\'s head and shoulder fill one side of the near foreground, blurred and cut by the frame edge; the subject faces the camera beyond.'],
  ['Side on', 'Strict side view, orthographic: no perspective convergence.'],
  ['Symmetrical', 'The subject is centred on the vertical middle axis and the left and right halves mirror each other in their main shapes.'],
  ['Blurred background', 'Subject sharp; background blurred with feGaussianBlur (stdDeviation 6-12) and its shapes drawn large, as if close behind the subject.'],
  ['Wide-angle lens', 'Exaggerated perspective: nearby objects large and close to the frame edge, parallel lines converging steeply toward vanishing points near the frame, much of the setting visible.']]) };

const LIGHT = { key: 'lighting', label: 'Lighting', options: choice([
  ['Low warm sun', 'Sun just above the horizon on one side: lit surfaces orange-yellow (around #f4b860), shadows at least three times as long as the objects are tall, shadows tinted blue (around #6a86b8), a bright rim on edges facing the sun.'],
  ['Dusk with lit windows', 'Sky a deep blue gradient (#1e2f5a to #3a5a8c), no direct sun and no hard shadows, artificial lights such as windows and lamps as small yellow-orange shapes with a glow around them.'],
  ['Soft overhead light', 'Diffuse light from above: no hard shadow edges, soft dark areas only where objects touch surfaces, darkest and lightest areas within a 50% lightness range.'],
  ['Side window light', 'Light from one side through a window: each form bright on that side and falling off to dark across a soft gradient, a window-shaped light patch on a nearby surface.'],
  ['Three-point studio', 'Key light from the upper front-left, a weaker fill from the right, a thin bright rim along the back edge of the subject, a plain backdrop.'],
  ['Large soft light', 'One large soft light from the upper front: broad smooth highlights, blurred shadow edges, a soft elliptical contact shadow under the subject.'],
  ['Backlit', 'Light source behind the subject: a bright rim along the subject\'s silhouette, the side facing the viewer darker than the background.'],
  ['Warm light, teal shadows', 'Lit side warm orange, shadow side teal-blue, deepest shadows near black, a low-opacity white haze gradient in the background.'],
  ['Neon', 'Visible magenta (#ff2bd6) and cyan (#22e5ff) light sources with a coloured glow around each, reflections of those colours on wet or glossy surfaces, everything else near black.'],
  ['Night, one light', 'At least 60% of the canvas below 25% lightness, one or two visible light sources with a radial glow, nearby surfaces lit in the light\'s colour, falling to dark within a short distance.'],
  ['Candlelight', 'Small flames are the only light: an orange glow (around #ffb24a) around each, surfaces lit only close to the flames, faces lit from below, everything else near black.'],
  ['One hard light', 'A single hard light from one side: sharp-edged shadows, at least 40% of the canvas in near-black shadow, low-opacity white light beams where the air is hazy.'],
  ['Flat even', 'Even light with no cast shadows: every surface shown in its own colour with minimal shading.']]) };

const TONE = { key: 'tone', label: 'Tone & atmosphere', options: choice([
  ['Light, high key', 'High key: at least 70% of the canvas above 70% lightness, soft low-contrast shading, pale colours.'],
  ['Dark, low key', 'Low key: at least 60% of the canvas below 30% lightness, the subject picked out by the few light areas.'],
  ['High contrast', 'Near-black and near-white areas placed next to each other, few mid-tones, hard edges between light and dark.'],
  ['Hazy distance', 'A haze layer over distant parts (white or blue at 20-50% opacity, stronger with distance), values compressed toward the middle.'],
  ['Faded warm', 'No pure black (darks lifted to brown-grey), colours desaturated by about a third, a warm yellow tint over everything, faint grain.'],
  ['Soft glow', 'A blurred bright copy of the light areas laid over them at low opacity, pinks and golds, softened edges.'],
  ['Vast scale', 'Very large forms (mountains, buildings, sky) fill most of the frame, with a figure or object under 5% of the frame height for scale, and at least three distance layers.'],
  ['Motion', 'The main lines run diagonally, motion streaks trail moving objects, figures are caught mid-action with limbs extended.'],
  ['Empty space', 'One small subject with at least 60% of the canvas left empty, cool desaturated colours.'],
  ['Warm interior close', 'Tight framing inside a room, warm orange-yellow lamp light as the only source, soft textures such as knit, wood and fabric filling the frame.'],
  ['Mostly hidden', 'Most of the scene in shadow, the subject only partly lit, one small bright light source.']]) };

const PALETTE = { key: 'palette', label: 'Colour', options: choice([
  ['Warm', 'Mostly reds, oranges and yellows (hues 0-60 degrees) with creams for the lights and one small blue accent.'],
  ['Cool', 'Mostly blues, teals and violets (hues 180-270 degrees) with one small orange accent.'],
  ['Muted', 'All colours below 35% saturation with close values, plus one accent colour at higher saturation.'],
  ['Vivid', 'Colours above 70% saturation, each main area a different hue, neighbouring areas differing by at least 20% in lightness.'],
  ['Pastel', 'Light tints only: lightness 75-90%, saturation 30-60%, no near-black except thin lines.'],
  ['Earthy', 'Ochre, olive, brown and terracotta (hues 20-90 degrees, saturation 25-55%).'],
  ['Neon', 'Magenta (#ff2bd6), cyan (#22e5ff) and lime (#b6ff2b) on near-black (#0b0b12).'],
  ['Black and gold', 'Near-black (#0d0d0d) and gold gradients (#c9a14a to #f3d58a) only, plus white for small highlights.'],
  ['Monochrome', 'Greys only, the full range from near-black to white.'],
  ['Limited', 'At most five colours plus lighter and darker versions of them.']]) };

const FORMAT = { key: 'format', label: 'Format & size', options: choice([
  ['Square', 'Square canvas, 1:1 (viewBox 0 0 1024 1024).'],
  ['Portrait 4:5', 'Portrait canvas, 4:5 (viewBox 0 0 1080 1350).'],
  ['Tall 9:16', 'Tall phone canvas, 9:16 (viewBox 0 0 1080 1920); keep key content out of the top and bottom 250 px.'],
  ['Landscape 16:9', 'Landscape canvas, 16:9 (viewBox 0 0 1920 1080).'],
  ['Cinematic 21:9', 'Ultra-wide cinematic canvas, 21:9 (viewBox 0 0 2520 1080).'],
  ['Print A4', 'A4 portrait print proportions (viewBox 0 0 2100 2970) with a safe margin of 100 units.'],
  ['Banner 3:1', 'Wide banner, 3:1 (viewBox 0 0 1500 500), content centred for cropping.']]) };

const DETAIL = { key: 'detail', label: 'Detail', options: choice([
  ['Simple', 'Under 80 SVG elements: only the shapes that define the subject, no texture.'],
  ['Rich', 'Rich detail: aim for over 1,000 lines of SVG, with secondary and tertiary detail on every part.'],
  ['Very rich', 'Very high detail: aim for over 5,000 lines of SVG, built up in several passes, with texture and small details such as scratches, stitches and grain visible at 200% zoom.'],
  ['Maximum', 'As detailed as the subject can carry: tens of thousands of lines, built part by part over many passes.']]) };

const BACKDROP = { key: 'background', label: 'Background', options: choice([
  ['Full scene', 'A complete environment behind the subject, reaching all four edges of the canvas.'], ['White', 'Plain white background with a soft contact shadow under the subject.'],
  ['Simple backdrop', 'A two-colour gradient backdrop with a contact shadow under the subject.'], ['Transparent', 'Transparent background, subject only.']]) };

const TEXT = { key: 'text', label: 'Exact text', hint: 'Words that must appear, spelled exactly' };
const AVOID = { key: 'avoid', label: 'Leave out', hint: 'Anything that must not appear' };
const pick = (field, labels, overrides = {}) => ({ ...field, ...overrides, options: field.options.filter(option => labels.includes(option.label)) });
const textSection = ['text', 'Exact text (letter for letter; no other words)', '{{text}}'];
const avoidSection = ['avoid', 'Leave out', '{{avoid}}'];
const CHECK = { id: 'check', title: 'Check', content: 'Preview the drawing and confirm that each instruction above is visible in the render: positions, sizes, counts, colours, light direction and the spelling of any text. Fix anything that is not, then preview again.', level: 0 };

// Sections render in field order; a section whose field is left empty drops out.
const template = (id, title, description, fields, lines, subject = { label: 'Subject', hint: 'What to draw: name the objects, people, colours and setting you want to see', heading: 'Subject' }) => ({
  id: `builtin_${id}`, title, description, revision: 1, builtin: true, deleted: false,
  fields: [{ key: 'task', label: subject.label, hint: subject.hint }, ...fields, { key: 'extra', label: 'Anything else', hint: 'Optional' }],
  sections: [{ id: 'subject', title: subject.heading, content: '{{task}}', level: 0 },
    ...lines.map(([sectionId, heading, content]) => ({ id: sectionId, title: heading, content, level: 0 })),
    { id: 'extra', title: 'Also', content: '{{extra}}', level: 0 }, CHECK],
});
const lines = (...fields) => fields.map(field => [field.key, field.label, `{{${field.key}}}`]);

const CHANGE = { label: 'What to change', hint: 'Name the element and what it should look like afterwards', heading: 'Change' };
const KEEP = ['keep', 'Keep', 'Keep everything not named above unchanged: subject, composition, style, lighting, colours and element ids. Edit the existing SVG in place rather than redrawing it.'];

export const DRAW_PROMPT_TEMPLATES = [
  template('draw_portrait', 'Draw: Person or character', 'A portrait, a character, or several people together.', [
    { key: 'framing', label: 'Framing', options: choice([
      ['Face close-up', 'The face fills at least 60% of the frame, with the eyes on the upper third line.'],
      ['Head and shoulders', 'Head and shoulders, cut just below the shoulders, the head in the upper half of the frame.'],
      ['Half body', 'From the waist up, with both hands visible.'],
      ['Full body', 'Head to feet, with at least 5% margin above the head and below the feet.'],
      ['Character sheet', 'Character sheet: the same character shown three times side by side, from the front, the side and the back, at the same height and in identical colours and clothing.'],
      ['Group', 'Two or more people interacting, each with a different face shape, hair, build and clothing.']]) },
    STYLE, LIGHT, TONE, PALETTE, BACKDROP, FORMAT, DETAIL, AVOID],
    lines({ key: 'framing', label: 'Framing' }, STYLE, LIGHT, TONE, PALETTE, BACKDROP, FORMAT, DETAIL).concat([avoidSection, ['use', 'Anatomy', 'Two eyes level with each other, five fingers on each visible hand, matching limb lengths, joints bending the right way, feet resting on the ground plane.']]),
    { label: 'Who', hint: 'Who: age, hair, skin, clothing and colours, expression (for example smiling, mouth closed), pose (for example arms crossed)', heading: 'Subject' }),
  template('draw_illustration', 'Draw: Scene or illustration', 'A place or moment with style, light and depth.', [STYLE, SHOT, LIGHT, TONE, PALETTE, FORMAT, DETAIL, BACKDROP, AVOID],
    [['style', 'Style', '{{style}}'], ['view', 'Viewpoint', '{{viewpoint}}'], ['light', 'Lighting', '{{lighting}}'], ['tone', 'Tone', '{{tone}}'], ['colour', 'Colour', '{{palette}}'], ['format', 'Format', '{{format}}'], ['detail', 'Detail', '{{detail}}'], ['back', 'Background', '{{background}}'], avoidSection]),
  template('draw_sticker', 'Draw: Sticker, emoji or cartoon', 'A single character or object to share.', [
    { key: 'look', label: 'Look', options: choice([
      ['Round and cute', 'Round body shapes, a head as wide as the body, large black eyes with one or two white highlight dots, pink oval blush marks under the eyes, pastel fills.'],
      ['Big head', 'The head about a third of the total height, short limbs, hands as rounded shapes without separate fingers.'],
      ['Thick outline cartoon', 'Black outlines 4-8 px thick, flat bright fills, the expression pushed to the extreme (mouth wide open or eyes squeezed shut).'],
      ['Emoji', 'A circle or rounded shape as the whole face or object, one expression, under 20 shapes, still identifiable in a 32 px preview.'],
      ['Mascot', 'A full-body character whose solid-black silhouette still shows what it is, holding or wearing one object that shows what it represents, turned three-quarters toward the viewer.'],
      ['Big expression', 'The face takes at least half the sticker; eyebrows, eyes and mouth are all pushed to the extreme of the expression named in the subject.']]) },
    { key: 'outline', label: 'Border', options: choice([
      ['Die-cut white', 'A white border 12-20 px wide around the whole silhouette, with a small soft drop shadow.'],
      ['Black outline', 'A black outer outline about twice as thick as the inner lines.'],
      ['No border', 'No border around the silhouette.']]) },
    PALETTE, AVOID],
    [['look', 'Look', '{{look}}'], ['outline', 'Border', '{{outline}}'], ['colour', 'Colour', '{{palette}}'], avoidSection, ['use', 'Use', 'Transparent background, one subject centred with equal padding on all sides, the subject still identifiable in a 128 px preview and as a solid-black silhouette. Verify with preview inspection:"asset".']]),
  template('draw_product', 'Draw: Product shot', 'A product shown for a shop listing, ad or launch.', [
    { key: 'setting', label: 'Setting', options: choice([
      ['White seamless', 'On a seamless white background with a soft contact shadow, nothing else in the frame.'],
      ['Colour seamless', 'On a seamless single-colour background in a hue that differs from the product\'s main colour.'],
      ['Pedestal', 'Standing on a cylinder or box plinth with two or three simple geometric props (spheres, cubes) in colours matching the product.'],
      ['In use', 'In use in the everyday place named in the subject (for example a kitchen counter or a desk), with two to four related objects around it.'],
      ['Flat lay', 'Seen from straight above on a flat surface, arranged with three to six related props spaced evenly.'],
      ['Floating', 'Floating above the ground with a shadow beneath it and three to eight related elements around it, such as splashes, ingredients or particles.'],
      ['In hand', 'Held in one hand that covers no more than a quarter of the product.']]) },
    { key: 'angle', label: 'Angle', options: choice([
      ['Front', 'Straight-on front view.'], ['Three quarter', 'Three-quarter view showing the front and one side.'], ['Top down', 'Top-down view.'],
      ['Detail', 'Close detail of the material, texture or key feature, filling the frame.'], ['Line-up', 'Several variants or colours lined up side by side at the same scale.']]) },
    pick(LIGHT, ['Three-point studio', 'Large soft light', 'Side window light', 'Low warm sun', 'Backlit', 'One hard light']), PALETTE, FORMAT, DETAIL, TEXT, AVOID],
    [['setting', 'Setting', '{{setting}}'], ['angle', 'Angle', '{{angle}}'], ['light', 'Lighting', '{{lighting}}'], ['colour', 'Colour', '{{palette}}'], ['format', 'Format', '{{format}}'], ['detail', 'Detail', '{{detail}}'], textSection, avoidSection,
      ['use', 'Use', 'The product has the shape, proportions, colours, logo position and label text given in the description or the reference image. Glass shows reflections and see-through areas, metal shows sharp highlights, fabric shows weave or folds. No text appears other than the product\'s own label.']],
    { label: 'Product', hint: 'The product: shape, size, materials, colours, logo and label text', heading: 'Product' }),
  template('draw_graphic', 'Draw: Poster, flyer or social post', 'A designed graphic whose words must be exact.', [
    TEXT, { key: 'subtext', label: 'Smaller text', hint: 'Date, place, price, call to action' },
    { key: 'format', label: 'Format', options: choice([
      ['Square post', 'Square social post, 1080 x 1080 (viewBox 0 0 1080 1080).'],
      ['Portrait post', 'Portrait social post, 1080 x 1350 (viewBox 0 0 1080 1350).'],
      ['Story', 'Story or reel cover, 1080 x 1920 (viewBox 0 0 1080 1920); keep text out of the top and bottom 250 px.'],
      ['Poster', 'Portrait poster, 2:3 (viewBox 0 0 1800 2700).'],
      ['Flyer A5', 'A5 flyer proportions (viewBox 0 0 1480 2100) with a 60 unit margin.'],
      ['Thumbnail', 'Video thumbnail, 1280 x 720 (viewBox 0 0 1280 720): a headline of five words or fewer with letters at least 15% of the canvas height, and one face or object filling at least a third of the frame.'],
      ['Banner', 'Wide header banner, 1500 x 500 (viewBox 0 0 1500 500).'],
      ['Card', 'Greeting or invitation card, 5:7 portrait (viewBox 0 0 1000 1400).']]) },
    { key: 'layout', label: 'Layout', options: choice([
      ['Headline over image', 'A picture filling the canvas, with the headline placed over an area of it that has little detail, on a dark or light band if needed for contrast.'],
      ['Split', 'The picture on one half of the canvas, the text on the other half.'],
      ['Lots of empty space', 'One subject under 30% of the canvas, at least half the canvas empty, the text small.'],
      ['Type only', 'The words themselves are the main graphic, set large across at least half the canvas, with no picture.'],
      ['Grid', 'Items in an even grid, each with a short label underneath.'],
      ['Title band', 'A picture with a solid band of colour across the top or bottom holding the title.']]) },
    { key: 'type', label: 'Lettering', options: choice([
      ['Bold sans', 'Heavy sans-serif headline (Arial Black, Segoe UI Black, sans-serif), letter-spacing -0.02em.'], ['Serif', 'High-contrast serif (Georgia, \'Times New Roman\', serif), letter-spacing 0.05em.'],
      ['Script', 'A cursive script font for the headline (\'Segoe Script\', cursive) and a plain sans-serif for the details.'], ['Offset shadow', 'Heavy display letters with a solid shadow in a second colour offset 4-8 px down and to the right.'],
      ['Condensed', 'Tall narrow capitals (Impact, \'Arial Narrow\', sans-serif condensed).'], ['Hand lettered', 'Letters drawn as paths, with a slightly uneven baseline and varying stroke width.']]) },
    STYLE, PALETTE, AVOID],
    [textSection, ['subtext', 'Smaller text (exact)', '{{subtext}}'], ['format', 'Format', '{{format}}'], ['layout', 'Layout', '{{layout}}'], ['type', 'Lettering', '{{type}}'], ['style', 'Style', '{{style}}'], ['colour', 'Colour', '{{palette}}'], avoidSection,
      ['use', 'Use', 'Set every word as real SVG text with local font stacks (Segoe UI, Arial, Georgia, sans-serif or serif), spelled exactly as given. The headline is the largest text, at least twice the size of the details. Text has at least 4.5:1 contrast with what is behind it and sits inside the canvas with no clipping or overlap; check preview text diagnostics.']],
    { label: 'Purpose', hint: 'What it is for (event, sale, announcement) and what picture to show', heading: 'Purpose' }),
  template('draw_logo', 'Draw: Logo or icon', 'A mark that still works at 24 pixels.', [
    { key: 'name', label: 'Name', hint: 'Brand or product name, spelled exactly' },
    { key: 'style', label: 'Construction', options: choice([['Geometric', 'Built from circles, squares and straight lines on a consistent grid.'], ['Curved', 'Built from smooth hand-shaped curves with no straight lines.'], ['Monogram', 'A monogram built from the initials.'], ['Emblem', 'An emblem or badge: everything inside one outer shape such as a circle or shield.'],
      ['Wordmark', 'A wordmark: the name itself in custom-shaped letters, with no separate symbol.'], ['Mascot', 'A simplified character drawn in under 15 shapes.'], ['Negative space', 'Two shapes whose gap forms a second shape named in the brief, identifiable on its own.']]) },
    { key: 'size', label: 'Grid & scale', options: choice([
      ['24px UI icon', '24x24 origin-aligned viewBox with live-area padding equal to stroke weight, keyline-balanced and pixel-snapped.'],
      ['32px icon', '32x32 origin-aligned viewBox with consistent stroke weight and corner radii.'],
      ['App icon / badge', '128x128 or 256x256 square mark whose parts stay separate, with no gaps closing up, in a 24 px preview.'],
      ['Logo + wordmark', 'Horizontal lockup: the mark on the left, the name on the right, the mark as tall as the capital letters or taller.']]) }, PALETTE],
    [['name', 'Name (exact spelling)', '{{name}}'], ['style', 'Construction', '{{style}}'], ['size', 'Grid & scale', '{{size}}'], ['colour', 'Colour', '{{palette}}'], ['use', 'Use', 'Transparent background. Must work in one colour and at 24 pixels; avoid fragile filters or hairline gaps. Verify with preview inspection:"asset".']],
    { label: 'Brand', hint: 'What the brand does, and any objects or letters the mark should show', heading: 'Brand' }),
  template('draw_space', 'Draw: Room, building or space', 'An interior, exterior or layout of a place.', [
    { key: 'kind', label: 'Kind', options: choice([
      ['Interior', 'Interior view of a room with furniture and at least three everyday objects such as books, cups or plants.'], ['Exterior', 'Exterior view of the building with its ground, sky and neighbouring surroundings.'],
      ['Floor plan', 'Top-down architectural floor plan with walls, doors, windows, furniture and room labels.'],
      ['Isometric room', 'Isometric cutaway room showing two walls and the floor, like a diorama.'],
      ['Garden or yard', 'Landscape design of a garden, yard or terrace.'], ['Storefront', 'A shop or café front facing the street.']]) },
    { key: 'design', label: 'Design style', options: choice([
      ['Scandinavian', 'Scandinavian: pale wood, white walls, wool and linen textiles, furniture with straight lines and no ornament.'], ['Japandi', 'Japandi: low furniture, unpainted wood and stone, muted earth tones, fewer than ten visible objects.'],
      ['Mid-century', 'Mid-century modern: tapered legs, walnut, mustard and teal accents.'], ['Industrial', 'Industrial: exposed brick, steel, concrete and bare filament bulbs.'],
      ['Minimalist', 'Modern minimalist: fewer than ten visible objects, plain flat surfaces in one or two colours.'], ['Bohemian', 'Bohemian: layered patterned rugs, many plants, rattan furniture.'],
      ['Traditional', 'Traditional: wall mouldings, turned wooden furniture, patterned upholstery.'], ['Cottage', 'Cottage: exposed ceiling beams, floral fabrics, many small objects on shelves.'],
      ['Brutalist', 'Brutalist: raw grey concrete in large blocky masses.'], ['Futuristic', 'Futuristic: curved walls, glossy white surfaces, light strips built into the edges.']]) },
    pick(SHOT, ['Eye level', 'Wide', 'Wide-angle lens', 'From above', 'Aerial', 'Symmetrical']), LIGHT, PALETTE, FORMAT, DETAIL, AVOID],
    [['kind', 'Kind', '{{kind}}'], ['design', 'Design style', '{{design}}'], ['view', 'Viewpoint', '{{viewpoint}}'], ['light', 'Lighting', '{{lighting}}'], ['colour', 'Colour', '{{palette}}'], ['format', 'Format', '{{format}}'], ['detail', 'Detail', '{{detail}}'], avoidSection,
      ['use', 'Scale', 'Lines converge to consistent vanishing points; doors are about 2 m tall, seats about 45 cm high, tables about 75 cm high, relative to each other.']],
    { label: 'Space', hint: 'The space: what it is for, its size, the furniture or features it must show', heading: 'Space' }),
  template('draw_diagram', 'Draw: Diagram or infographic', 'Information laid out so it can be read.', [
    { key: 'style', label: 'Kind', options: choice([['Flow', 'A flow diagram with one reading direction.'], ['System', 'A system diagram grouping parts and labelling their connections.'], ['Cutaway', 'A cutaway or exploded illustration with leader lines to labels.'], ['Timeline', 'A timeline with a single scale.'],
      ['Infographic', 'An infographic: a title and three to six sections, each with an icon, a number or fact, and a label of five words or fewer.'], ['Step by step', 'Numbered how-to steps, each a small picture with one line of text.'],
      ['Comparison', 'A side-by-side comparison with aligned rows for each point.'], ['Chart', 'A data chart (bar, line or pie as fits the data) with labelled axes and values from the given numbers only.'],
      ['Tree', 'A tree or org chart with one root and consistent levels.'], ['Mind map', 'A mind map radiating from one central idea.'], ['Map', 'A simple illustrated map with labelled places and a scale or compass.'],
      ['Labelled anatomy', 'A labelled drawing of an object, plant, animal or body part.']]) },
    { key: 'facts', label: 'Facts to show', hint: 'Labels, steps, numbers or data to include' },
    { key: 'finish', label: 'Visual treatment', options: choice([
      ['Flat boxes, white space', 'Flat-filled rounded boxes on white, 1 px light grey grid lines, at least 24 px between elements.'],
      ['Dark technical', 'Dark slate canvas (#1e242c) with light labels (#e6e9ef), 1 px borders and at most one accent colour used only on lines.'],
      ['Blueprint', 'Technical blueprint style with white 1 px lines on blue (#1d4e89), a fine grid, dimension ticks and labelled callouts.'],
      ['Isometric schematic', 'Isometric 30-degree schematic blocks with three-face shading (top lightest, left mid, right darkest) and straight leader lines to labels.'],
      ['Whiteboard', 'Slightly wavy lines as if drawn by hand, in blue, red and green marker colours on white.'],
      ['Textbook', 'Neutral colours, numbered circles as callouts, and a key listing what each number points to.']]) }, PALETTE, FORMAT],
    [['style', 'Kind', '{{style}}'], ['facts', 'Facts to show (exact)', '{{facts}}'], ['finish', 'Visual treatment', '{{finish}}'], ['colour', 'Colour', '{{palette}}'], ['format', 'Format', '{{format}}'], ['use', 'Use', 'Compute grid columns, rows and routing lanes first. Labels at least 12 px in a local font, none overlapping a line or shape, connectors crossing as little as possible, only the facts given, and a legend only if colour carries meaning.']],
    { label: 'Topic', hint: 'What it should explain', heading: 'Topic' }),
  template('draw_comic', 'Draw: Comic or storyboard', 'A story told across panels with consistent characters.', [
    { key: 'panels', label: 'Panels', options: choice([
      ['Single panel', 'A single panel with a caption below it.'], ['Three-panel strip', 'Three equal panels side by side: the situation, what happens, the outcome.'],
      ['Four-panel strip', 'Four equal panels read left to right.'], ['Comic page', 'Six panels in a 2 x 3 grid, with at least two panel sizes.'],
      ['Storyboard', 'Frames in a grid, each with a shot number above it and a one-line note under it.']]) },
    { key: 'text', label: 'Captions & dialogue', hint: 'Panel by panel, the exact words' },
    STYLE, TONE, PALETTE],
    [['panels', 'Panels', '{{panels}}'], ['text', 'Captions & dialogue (exact)', '{{text}}'], ['style', 'Style', '{{style}}'], ['tone', 'Tone', '{{tone}}'], ['colour', 'Colour', '{{palette}}'],
      ['use', 'Use', 'Each character has the same face, hair, clothing and colours in every panel. Gutters between panels are equal; speech balloons are placed in reading order, never over a face; lettering is real SVG text.']],
    { label: 'Story', hint: 'Characters (look and clothing) and what happens in each panel', heading: 'Story' }),
  template('draw_pattern', 'Draw: Pattern, wallpaper or colouring page', 'Artwork that fills a surface or is coloured in.', [
    { key: 'kind', label: 'Kind', options: choice([
      ['Seamless pattern', 'A seamless repeating tile: motifs that cross an edge continue on the opposite edge exactly.'],
      ['Phone wallpaper', 'Phone wallpaper (viewBox 0 0 1170 2532) with the top 400 and bottom 300 units kept plain.'],
      ['Desktop wallpaper', 'Desktop wallpaper (viewBox 0 0 2560 1440) with the left third kept plain for icons.'],
      ['Colouring page', 'Colouring page: black outlines only, closed shapes, white fills, no shading or grey.'],
      ['Mandala', 'A radially symmetrical mandala built from repeated rings of motifs.'],
      ['Border or frame', 'A decorative border or frame with an empty centre.']]) },
    STYLE, PALETTE, TONE, DETAIL],
    [['kind', 'Kind', '{{kind}}'], ['style', 'Style', '{{style}}'], ['colour', 'Colour', '{{palette}}'], ['tone', 'Tone', '{{tone}}'], ['detail', 'Detail', '{{detail}}']],
    { label: 'Motifs', hint: 'Motifs to repeat, such as lemons, waves or snowflakes', heading: 'Motifs' }),
  template('draw_asset', 'Draw: Game or interface asset', 'One reusable object checked at its real size.', [STYLE, { key: 'viewpoint', label: 'Projection', options: choice([
    ['Isometric', 'Isometric projection (30 degree axes, shared corners).'], ['Side view', 'Orthographic side view, facing right.'], ['Top down', 'Top-down view.'], ['Three quarter', 'Three-quarter view.']]) }, LIGHT, PALETTE, DETAIL,
    { key: 'size', label: 'Seen at', options: choice([['Icon size', 'Every part named in the subject stays distinguishable in a 32 px preview; verify with asset inspection.'], ['Sprite', 'Every part named in the subject stays distinguishable in a 128 px preview; verify with asset inspection.'], ['Large', 'Shown large, 512 pixels or more.']]) }],
    [['style', 'Style', '{{style}}'], ['view', 'Projection', '{{viewpoint}}'], ['light', 'Lighting', '{{lighting}}'], ['colour', 'Colour', '{{palette}}'], ['detail', 'Detail', '{{detail}}'], ['size', 'Size', '{{size}}'], ['use', 'Use', 'Transparent background, centred with even padding, a solid-black silhouette that still shows what the object is, and parts grouped with unique ids so they can be animated or recoloured. Inspect with preview inspection:"asset".']]),
  template('draw_ui_mockup', 'Draw: UI mockup or card', 'A static screen, HUD or interface component at 1:1 scale.', [
    { key: 'viewport', label: 'Viewport', options: choice([
      ['Mobile (390px)', '390px wide mobile screen at 1:1 scale, with tap targets at least 44 px high.'],
      ['Card / widget (480px)', '480px wide standalone UI card or widget: one heading largest, one primary button in the accent colour.'],
      ['Desktop panel (960px)', '960px wide desktop workspace panel with elements aligned to an 8 px grid.'],
      ['Game HUD (800px)', '800px wide game HUD overlay with meters, icons and numeric readouts with at least 4.5:1 contrast against the scene behind them.']]) },
    { key: 'theme', label: 'Theme', options: choice([
      ['Dark UI', 'Dark surfaces (#121418 to #1c1f26), light text (#e8e8ea), 1 px borders (#2a2e36), one accent colour.'],
      ['Light UI', 'Light surfaces (#f6f7f9 and white), dark text (#1b1d21), one primary button in the accent colour.'],
      ['High contrast', 'Black and white plus one accent colour, text contrast at least 7:1, states shown by both fill and border changes.']]) }, PALETTE],
    [['viewport', 'Viewport', '{{viewport}}'], ['theme', 'Theme', '{{theme}}'], ['colour', 'Colour', '{{palette}}'], ['use', 'Use', 'Static mockup only. Plausible names, numbers and labels instead of placeholder text, local font stacks (Segoe UI, Arial, sans-serif), spacing in multiples of 8 px; check preview text diagnostics for clipping or overlap.']]),
  template('draw_reference', 'Draw: From a reference image', 'Use attached images as the subject, the layout or the style.', [
    { key: 'treatment', label: 'Use the image to', options: choice([
      ['Trace to vector', 'Trace the reference into vector shapes with the same outlines, proportions and colours.'],
      ['Restyle', 'Redraw the reference in the style below with the same subject, pose and composition.'],
      ['Finish a sketch', 'Turn the attached sketch into finished artwork with the same layout and poses.'],
      ['Portrait from photo', 'Make an illustrated portrait of the person in the photo with the same face shape, hairstyle, hair colour, skin tone, eye shape and features such as glasses, beard or marks.'],
      ['Combine', 'Combine the attached images into one scene; say which part comes from which image.'],
      ['Style only', 'Take only the style, colours and textures from the reference; the subject comes from the text.']]) },
    STYLE, PALETTE, DETAIL, AVOID],
    [['treatment', 'Use the image to', '{{treatment}}'], ['style', 'Style', '{{style}}'], ['colour', 'Colour', '{{palette}}'], ['detail', 'Detail', '{{detail}}'], avoidSection],
    { label: 'Subject', hint: 'What to draw, and what each attached image is for', heading: 'Subject' }),

  template('revise_part', 'Revise: Change one part', 'Add, remove or replace one thing and leave the rest alone.', [
    { key: 'kind', label: 'Kind of change', options: choice([
      ['Add', 'Add the element named above with the same line weight, fills and light direction as the rest, sized for its distance from the viewer.'],
      ['Remove', 'Remove the element named above and continue the background across the gap, leaving no outline or empty patch.'],
      ['Replace', 'Replace the element named above with the new one at the same position and scale.'],
      ['Move or resize', 'Move or resize the element named above.'],
      ['Recolour', 'Recolour only the element named above.'],
      ['Fix text', 'Correct or change the text named above, spelled exactly as given.'],
      ['Pose or expression', 'Change the pose or expression named above, keeping the same character.']]) }, AVOID],
    [['kind', 'Kind of change', '{{kind}}'], avoidSection, KEEP], CHANGE),
  template('revise_restyle', 'Revise: Restyle', 'New style, light, tone or colour for the same picture.', [STYLE, LIGHT, TONE, PALETTE],
    [['style', 'New style', '{{style}}'], ['light', 'New lighting', '{{lighting}}'], ['tone', 'New tone', '{{tone}}'], ['colour', 'New colour', '{{palette}}'],
      ['keep', 'Keep', 'Keep the subject, composition and layout; change only the look named here.']],
    { label: 'What to change', hint: 'Optional notes on the new look', heading: 'Change' }),
  template('revise_reframe', 'Revise: Reframe or resize', 'Change the framing, canvas or viewpoint.', [
    { key: 'reframe', label: 'Reframe', options: choice([
      ['Zoom out', 'Zoom out: extend the scene beyond the current edges, continuing every shape that touched an edge.'],
      ['Crop tighter', 'Crop in so the main subject fills at least 60% of the frame.'],
      ['New aspect', 'Change the canvas to the format below, rearranging elements instead of stretching them.'],
      ['New viewpoint', 'Show the same scene from the viewpoint below.'],
      ['Rebalance', 'Move the main subject onto a third line, with similar amounts of detail on the left and right halves.']]) },
    FORMAT, SHOT],
    [['reframe', 'Reframe', '{{reframe}}'], ['format', 'Format', '{{format}}'], ['view', 'Viewpoint', '{{viewpoint}}'], ['keep', 'Keep', 'Keep the subject, style and colours the same.']],
    { label: 'What to change', hint: 'Optional notes', heading: 'Change' }),
  template('revise_detail', 'Revise: More detail or polish', 'Push the finish further without changing the design.', [
    DETAIL, { key: 'focus', label: 'Focus on', options: choice([
      ['Materials', 'Textures and materials: wear marks, wood grain, fabric weave, reflections on glossy surfaces.'], ['Light and shadow', 'Light and shadow: cast shadows, darker occlusion where forms meet, highlights on the lit edges.'],
      ['Edges', 'Edges and lines: line weights varied from 1 to 4 px, no gaps or overlaps where lines join.'], ['Background', 'The background: at least three distance layers and more objects in it.'],
      ['Faces and hands', 'Faces and hands: five fingers per hand, eyelids, lips and knuckles drawn as separate shapes.'], ['Text and labels', 'Text and labels: aligned to a common edge, even spacing, no clipping.']]) }],
    [['detail', 'Detail', '{{detail}}'], ['focus', 'Focus on', '{{focus}}'], KEEP],
    { label: 'What to change', hint: 'Optional notes on which parts need work', heading: 'Change' }),
];

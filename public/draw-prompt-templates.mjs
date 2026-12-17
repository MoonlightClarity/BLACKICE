// The Draw tab's built-in prompt templates. Each choice is a plain name the user
// can pick and the precise wording a model draws better from.
const choice = pairs => pairs.map(([label, text]) => ({ label, text }));
const STYLE = { key: 'style', label: 'Style', options: choice([
  ['Flat vector', 'Flat vector illustration: clean shapes, a few value steps per form, crisp edges, no texture noise.'],
  ['Cel shaded', 'Cel shading: confident outlines with varied weight, two or three hard-edged tones per form, sharp highlights.'],
  ['Painterly', 'Painterly rendering: soft and hard edges mixed, layered gradients, visible brush-like shape variation and texture.'],
  ['2.5D', '2.5D: layered depth with parallax-ready planes, consistent light direction, bevels and drop shadows that give volume.'],
  ['Isometric', 'True isometric projection (30 degree axes), consistent three-face lighting, precise alignment.'],
  ['Photographic', 'Photographic realism: physically plausible light, materials with reflection and roughness, depth of field, atmosphere and film grain.'],
  ['Line art', 'Line art: pure linework with deliberate weight variation and hatching for value, no fills beyond the paper.']]) };
const VIEW = { key: 'viewpoint', label: 'Viewpoint', options: choice([
  ['Eye level', 'Eye-level view with a clear horizon.'], ['Low angle', 'Low angle looking up, so the subject towers.'], ['From above', 'High angle looking down.'],
  ['Side on', 'Strict side view, orthographic.'], ['Close-up', 'Close-up framing that shows surface detail.'], ['Wide', 'Wide establishing shot with foreground, middle ground and distance.']]) };
const LIGHT = { key: 'lighting', label: 'Lighting', options: choice([
  ['Golden hour', 'Low warm key light, long soft shadows, cool fill from the sky, rim light on edges.'],
  ['Overcast', 'Soft diffuse light from above, gentle gradients, shadows only where forms touch.'],
  ['Studio', 'Studio three-point lighting: key, fill and rim against a controlled backdrop.'],
  ['Night', 'Night: dark values, one or two motivated light sources with glow and falloff, cool ambient.'],
  ['Dramatic', 'Hard single key light, deep shadows, high contrast, light shafts where the air is hazy.']]) };
const PALETTE = { key: 'palette', label: 'Colour', options: choice([
  ['Warm', 'Warm palette of ambers, rusts and creams with a cool accent.'], ['Cool', 'Cool palette of blues and teals with a warm accent.'],
  ['Muted', 'Muted, low-saturation palette with close values and one accent.'], ['Vivid', 'Saturated, high-energy palette with clear value separation.'],
  ['Monochrome', 'Monochrome: value only, full range from near black to white.'], ['Limited', 'Limited palette of no more than five colours plus their tints.']]) };
const DETAIL = { key: 'detail', label: 'Detail', options: choice([
  ['Simple', 'Economical: every shape earns its place.'],
  ['Rich', 'Rich detail: aim for over 1,000 lines of SVG, with secondary and tertiary detail on every part.'],
  ['Very rich', 'Very high detail: aim for over 5,000 lines of SVG, built up in several passes, with texture, wear and small incidents that reward zooming in.'],
  ['Maximum', 'As detailed as the subject can carry: tens of thousands of lines, built part by part over many passes.']]) };
const BACKDROP = { key: 'background', label: 'Background', options: choice([
  ['Full scene', 'A complete environment behind the subject.'], ['Simple backdrop', 'A simple gradient backdrop with a contact shadow.'], ['Transparent', 'Transparent background, subject only.']]) };

const template = (id, title, description, fields, lines) => ({
  id: `builtin_${id}`, title, description, revision: 1, builtin: true, deleted: false,
  fields: [{ key: 'task', label: 'Subject', hint: 'What to draw, in your own words' }, ...fields, { key: 'extra', label: 'Anything else', hint: 'Optional' }],
  sections: [{ id: 'subject', title: 'Subject', content: '{{task}}', level: 0 },
    ...lines.map(([sectionId, heading, content]) => ({ id: sectionId, title: heading, content, level: 0 })),
    { id: 'extra', title: 'Also', content: '{{extra}}', level: 0 }],
});

export const DRAW_PROMPT_TEMPLATES = [
  template('draw_illustration', 'Draw: Illustration', 'A scene or subject with style, light and depth.', [STYLE, VIEW, LIGHT, PALETTE, DETAIL, BACKDROP],
    [['style', 'Style', '{{style}}'], ['view', 'Viewpoint', '{{viewpoint}}'], ['light', 'Lighting', '{{lighting}}'], ['colour', 'Colour', '{{palette}}'], ['detail', 'Detail', '{{detail}}'], ['back', 'Background', '{{background}}']]),
  template('draw_asset', 'Draw: Game or interface asset', 'One reusable object that reads at its real size.', [STYLE, { key: 'viewpoint', label: 'Projection', options: choice([
    ['Isometric', 'Isometric projection.'], ['Side view', 'Orthographic side view, facing right.'], ['Top down', 'Top-down view.'], ['Three quarter', 'Three-quarter view.']]) }, PALETTE, DETAIL,
    { key: 'size', label: 'Seen at', options: choice([['Icon size', 'Must read clearly at 32 pixels.'], ['Sprite', 'Must read clearly at 128 pixels.'], ['Large', 'Shown large, 512 pixels or more.']]) }],
    [['style', 'Style', '{{style}}'], ['view', 'Projection', '{{viewpoint}}'], ['colour', 'Colour', '{{palette}}'], ['detail', 'Detail', '{{detail}}'], ['size', 'Size', '{{size}}'], ['use', 'Use', 'Transparent background, centred with even padding, a clear silhouette, and parts grouped with ids so they can be animated or recoloured.']]),
  template('draw_logo', 'Draw: Icon or logo', 'A mark that stays clear when small.', [
    { key: 'style', label: 'Character', options: choice([['Geometric', 'Geometric construction from circles, squares and a consistent grid.'], ['Organic', 'Organic, hand-shaped curves with optical balance.'], ['Monogram', 'A monogram built from the initials.'], ['Emblem', 'An emblem or badge with a contained composition.']]) }, PALETTE],
    [['style', 'Character', '{{style}}'], ['colour', 'Colour', '{{palette}}'], ['use', 'Use', 'Transparent background. It must work in one colour and at 24 pixels; show the construction through consistent weights and spacing.']]),
  template('draw_diagram', 'Draw: Diagram', 'Relationships laid out so they can be read.', [
    { key: 'style', label: 'Kind', options: choice([['Flow', 'A flow diagram with one reading direction.'], ['System', 'A system diagram grouping parts and labelling their connections.'], ['Cutaway', 'A cutaway illustration with leader lines to labels.'], ['Timeline', 'A timeline with a single scale.']]) }, PALETTE],
    [['style', 'Kind', '{{style}}'], ['colour', 'Colour', '{{palette}}'], ['use', 'Use', 'Readable labels with room around them, no crossing connectors where avoidable, and a legend only if colour carries meaning.']]),
];

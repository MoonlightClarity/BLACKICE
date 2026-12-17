// The Draw tab's built-in prompt templates. Each choice is a plain name the user
// can pick and the precise wording a model draws better from.
const choice = pairs => pairs.map(([label, text]) => ({ label, text }));
const STYLE = { key: 'style', label: 'Style', options: choice([
  ['Flat vector', 'Flat vector illustration: clean shapes, a few value steps per form, crisp edges, no texture noise.'],
  ['Cel shaded', 'Cel shading: confident outlines with varied weight, two or three hard-edged tones per form, sharp highlights, hue-shifted shadows.'],
  ['Painterly', 'Painterly rendering: soft and hard edges mixed, layered gradients, visible brush-like shape variation and texture.'],
  ['2.5D', '2.5D: layered depth with parallax-ready planes, consistent light direction, thin bevels and grounding shadows that give volume.'],
  ['Isometric', 'True isometric projection (30 degree axes), consistent three-face lighting, precise shared-corner alignment.'],
  ['Photographic', 'Photographic realism: physically plausible light, materials with reflection and roughness, depth of field, atmosphere and subtle film grain.'],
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
    ['Isometric', 'Isometric projection (30 degree axes, shared corners).'], ['Side view', 'Orthographic side view, facing right.'], ['Top down', 'Top-down view.'], ['Three quarter', 'Three-quarter view.']]) }, LIGHT, PALETTE, DETAIL,
    { key: 'size', label: 'Seen at', options: choice([['Icon size', 'Must read clearly at 32 pixels; verify with asset inspection.'], ['Sprite', 'Must read clearly at 128 pixels; verify with asset inspection.'], ['Large', 'Shown large, 512 pixels or more.']]) }],
    [['style', 'Style', '{{style}}'], ['view', 'Projection', '{{viewpoint}}'], ['light', 'Lighting', '{{lighting}}'], ['colour', 'Colour', '{{palette}}'], ['detail', 'Detail', '{{detail}}'], ['size', 'Size', '{{size}}'], ['use', 'Use', 'Transparent background, centred with even padding, a clear silhouette, and parts grouped with unique ids so they can be animated or recoloured. Inspect with preview inspection:"asset".']]),
  template('draw_logo', 'Draw: Icon or logo', 'A mark that stays clear when small.', [
    { key: 'style', label: 'Character', options: choice([['Geometric', 'Geometric construction from circles, squares and a consistent grid.'], ['Organic', 'Organic, hand-shaped curves with optical balance.'], ['Monogram', 'A monogram built from the initials.'], ['Emblem', 'An emblem or badge with a contained composition.']]) },
    { key: 'size', label: 'Grid & scale', options: choice([
      ['24px UI icon', '24x24 origin-aligned viewBox with live-area padding equal to stroke weight, keyline-balanced and pixel-snapped.'],
      ['32px icon', '32x32 origin-aligned viewBox with consistent stroke weight and corner radii.'],
      ['App icon / badge', '128x128 or 256x256 square mark that still reads cleanly down to 24 pixels.'],
      ['Logo + wordmark', 'Horizontal lockup pairing a simple mark with balanced typography.']]) }, PALETTE],
    [['style', 'Character', '{{style}}'], ['size', 'Grid & scale', '{{size}}'], ['colour', 'Colour', '{{palette}}'], ['use', 'Use', 'Transparent background. Must work in one colour and at 24 pixels; avoid fragile filters or hairline gaps. Verify with preview inspection:"asset".']]),
  template('draw_diagram', 'Draw: Diagram', 'Relationships laid out so they can be read.', [
    { key: 'style', label: 'Kind', options: choice([['Flow', 'A flow diagram with one reading direction.'], ['System', 'A system diagram grouping parts and labelling their connections.'], ['Cutaway', 'A cutaway illustration with leader lines to labels.'], ['Timeline', 'A timeline with a single scale.']]) },
    { key: 'finish', label: 'Visual treatment', options: choice([
      ['Clean editorial', 'Crisp flat vector boxes, clear hierarchy, quiet grid lines and generous whitespace.'],
      ['Dark technical', 'Dark slate canvas with high-contrast labels, thin structural borders and restrained accent lines.'],
      ['Blueprint', 'Technical blueprint style with fine grid, dimension ticks and crisp vector callouts.'],
      ['Isometric schematic', 'Isometric 30-degree schematic blocks with consistent three-face shading and clean leader lines.']]) }, PALETTE],
    [['style', 'Kind', '{{style}}'], ['finish', 'Visual treatment', '{{finish}}'], ['colour', 'Colour', '{{palette}}'], ['use', 'Use', 'Compute grid columns, rows and routing lanes first. Readable local-font labels with room around them, no crossing connectors where avoidable, and a legend only if colour carries meaning.']]),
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
];

/**
 * The bundled `visual-reproduction` skill: how a model, text-only or not, analyses images, screens and videos and
 * rebuilds what it sees (a photo as a 3D render, a design as a web page) with `inspect_image` and `compare_images`.
 * @module @hackdevcode/dsh-llm-vision-bridge/skill
 */

/** The skill's name. */
export const SKILL_NAME = 'visual-reproduction'

/** What the skill is for, as the skill catalog shows it. */
export const SKILL_DESCRIPTION = 'Analyse images, screenshots, web pages and videos in detail, and rebuild what they show '
  + '(a photo as a photoreal 3D render, a design as a web page) by measuring and comparing until it matches. Works for text-only models.'

/** When a model should load it. */
export const SKILL_WHEN_TO_USE = 'Load when asked to recreate, copy or match an image, photo, render or design exactly; '
  + 'to analyse the visuals of a website or app; to read details from screenshots; or to understand what happens in a video.'

/** The skill body. */
export const SKILL_CONTENT = `# Visual analysis and reproduction

You may be a text-only model: images reach you as descriptions headed \`[image sha256:1a2b3c4d5e6f7081, WxH, ...]\`. The short
\`sha256:\` handle names that image. Pass it, or an image file path, to \`inspect_image\` or \`compare_images\` to look
again with a specific question. Both tools also report colours measured from the pixels; trust those over estimates.

## Looking closely

- \`inspect_image\` with \`focus\`:
  - \`ui\`: clickable elements with their state and pixel centres.
  - \`text\`: a verbatim transcription.
  - \`design\`: a page spec with px sizes, fonts and #rrggbb colours.
  - \`3d\`: a reproduction brief covering geometry, PBR materials, lights, camera and finish.
  - \`chart\`: the values.
  - \`motion\`: several video frames in order.
  - \`detail\`: every small thing from 2 pixels up, found by searching all pixels, listed with position, size and colour,
    and looked at enlarged. Use it for faults, marks, texture, materials and before copying something exactly.
- Small details (small text, an icon, a material texture): pass \`region: [x, y, width, height]\` in the image's own
  pixels. The region is enlarged before the vision model sees it.
- Ask one concrete question at a time ("what is the exact label of the button at about 840,96?") rather than asking
  for everything again.
- Video: call \`read_video\`, then \`inspect_image\` with the frames' handles in order and \`focus: motion\`. Use a shorter
  \`start\`/\`end\` window for a fast moment.

## Analysing a website or app visually

1. Website: \`take_screenshot\` of the chrome tools (load the \`chrome\` group when it is listed), at the viewport size
   that matters. Native app: \`desktop_screenshot\` of its window.
2. \`inspect_image\` it with \`focus: design\` for the look, \`ui\` for what to click and \`text\` for the content.
3. To act, use the element positions from \`ui\`. After acting, take a new screenshot and check the result.
4. Prefer the page's own structure (DOM, accessibility tree) when a tool gives it. Use the image for what only the
   pixels show: colours, spacing, imagery, rendering problems.

## Rebuilding a photo or render in 3D (photoreal)

1. \`inspect_image\` the reference with \`focus: 3d\`. Then zoom with \`region\` into each important object for its
   material and fine geometry.
2. Write the scene as a script for the 3D tool you have. In Blender, run a Python script with
   \`blender --background --python scene.py\`, or use the connected Blender app's tools.
   - Use the Cycles renderer, and set the resolution to the reference's aspect ratio.
   - Model with real-world sizes in metres.
   - Use Principled BSDF materials with the brief's roughness and metallic values. Light with area lights, or an HDRI
     close to the brief.
   - Place the camera with the estimated focal length, height and tilt.
3. Colours: the measured \`#rrggbb\` values are sRGB. A Blender colour socket takes linear values, so convert each
   channel c in 0-1 first: c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4. Do not convert colours used in an
   image texture.
4. Render to a PNG at the reference's aspect ratio. Use a low sample count while iterating and a high one for the
   final render.
5. \`compare_images\` with \`reference\` = the original, \`candidate\` = the render, and \`focus: 3d\`. Fix the largest
   differences it lists, with the numbers it gives, then render and compare again.
6. Repeat until the measured score stops improving across two rounds, or matches what was asked. Then make the
   final render.
7. Report the final score and what still differs. A perfect match is rarely possible; say so plainly instead of
   claiming it.

## Rebuilding a design as a web page

1. \`inspect_image\` the design with \`focus: design\`, then use \`region\` for typography and component details.
2. Write the HTML and CSS with the measured colours and the spec's px values.
3. Screenshot the page at the design's width.
4. \`compare_images\` with \`focus: design\`, fix the largest differences, and repeat until the score stops improving.
`

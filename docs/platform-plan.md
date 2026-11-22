# Platform plan: vision for every model, sharper desktop control, a steadier app

This plan covers three tracks. Each item says what "done" means and how it is verified. Items inside a track are ordered
by value; items in different tracks are independent.

## Track A: every model can see

Today a model whose route does not accept images receives a placeholder (`[image omitted because this model accepts
text only …]`). Screenshots from desktop control, pasted images and video frames are invisible to it, so DeepSeek's
text models and most local models cannot work from what is on screen.

1. **Vision bridge (done).** The LLM runtime gains one registration point, an image describer. When a request
   with images goes to a text-only model, the runtime asks the describer for each image and sends its description in
   place of the placeholder. A new plugin, `@hackdevcode/dsh-llm-vision-bridge`, provides the describer: it picks a
   vision-capable model the installation already has (a configured one first, otherwise the first model that accepts
   images, preferring the same provider) and asks it for a detailed, faithful description: visible text verbatim,
   layout, controls and their states, errors, charts and their values. Descriptions are cached per attachment, so
   every later request in the conversation sends the same text and the provider's prompt cache keeps working.
   Done when a text-only model answers questions about a pasted image and a desktop screenshot, and the unit tests
   cover selection, caching, failure fallback and recursion safety.
2. **Local fallback without a vision model (done; verified on Windows and Kali).** When no vision route works, the describer still reads the image locally:
   Windows OCR (`Windows.Media.Ocr`, no install), `tesseract` on Linux and macOS when present, plus size and dominant
   layout facts. The model then gets the text on screen, which is most of what desktop work needs. Done when a
   text-only setup with no vision model reads a screenshot's text on Windows and on Kali.
3. **Video understanding (done with FFmpeg; the browser-decoder fallback is deferred).** A `read_video` tool
   ([tool-video](../packages/media/tool-video/README.md)) samples a video file into keyframes at scene changes plus
   regular samples, stores them as image attachments, and returns them with timestamps; on a text-only model the bridge
   describes each frame, so the model gets a timeline. Done when a
   text-only model summarizes a 1-minute screen recording with correct timestamps.
4. **Settings row.** Settings → Models shows which model describes images for text-only models, lets the person pick
   one, and offers "OCR only" for fully local use.

## Track B: desktop control on Windows and Linux

5. **Screen understanding for text-only models.** `desktop_screenshot` returns, beside the image, the accessible
   control tree summary and OCR text of the window, so text-only models act from structure first and pixels second.
6. **Target by description.** `desktop_element` accepts "the blue Save button in the dialog" style queries, resolved
   against names, roles and OCR words with a confidence and the runner-up, instead of only exact names.
7. **Self-healing actions.** When an `expect` fails, the tool re-reads the window and retries once through the other
   input route (accessibility invoke ↔ real click) before reporting, and says which route worked.
8. **Linux Wayland without XWayland gaps.** Native Wayland windows on GNOME and KDE through their window APIs and
   the RemoteDesktop portal (input with a one-time consent), so native GTK 4 and Qt apps are controllable too.
9. **Recorded tasks.** Record a successful desktop sequence as a replayable, parameterized playbook.

## Track C: smoothness and stability of web and desktop

10. **Startup.** Measure cold start to first paint and to interactive in the desktop app; lazy-load heavy client
    plugins (diff viewer, office previews, charts) so the composer is usable first.
11. **Long sessions.** Virtualize the transcript for very long conversations and cap retained render state, so scrolling
    stays smooth past thousands of messages.
12. **Resilience.** Host restarts and lost connections resume the open session without a reload; provider errors are
    shown once with the action to take (key, quota, model), never as a stack trace.
13. **Crash and hang reporting.** A local crash log viewer in Settings, and a watchdog that restarts a hung host.
14. **Release gates.** Every installer passes the packaged smoke tests plus a live check of computer use, a plugin
    install and a model call before it is published.

## Order of work

Track A items 1 and 2 first, because they unlock every text-only model for screenshots and images; then Track B item
5, which builds on them; then the stability items, which are independent and can run alongside.

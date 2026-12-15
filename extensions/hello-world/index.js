// The smallest extension: one page that says hello. Mosby calls mount() the
// first time the page opens, with its empty body as el.
export function mount(el) {
  const h1 = document.createElement("h1");
  h1.textContent = "Hello world";
  // Mosby's CSS variables, so it follows the theme.
  h1.style.cssText = "margin: 24px; color: var(--text)";
  const p = document.createElement("p");
  p.textContent = "This is an example extension.";
  el.append(h1);
  el.append(p);
}

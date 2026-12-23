function card(stage, title, detail) {
  const box = document.createElement("section");
  box.className = "card";
  const heading = box.appendChild(document.createElement("h1"));
  heading.textContent = title;
  if (detail) box.appendChild(document.createElement("p")).textContent = detail;
  stage.replaceChildren(box);
  return box;
}

export function say(stage, title, detail) {
  card(stage, title, detail);
}

/** Asks for a password; the answer never leaves the page. */
export function ask(stage, title) {
  const form = card(stage, title).appendChild(document.createElement("form"));
  const field = form.appendChild(document.createElement("input"));
  field.type = "password";
  field.autocomplete = "off";
  form.appendChild(document.createElement("button")).textContent = "Open";
  field.focus();
  return new Promise((resolve) => {
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      stage.replaceChildren();
      resolve(field.value);
    });
  });
}

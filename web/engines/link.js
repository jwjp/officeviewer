/** An invisible link over a drawn page. `follow` gets the choice of the reader. */
export function linkOver(title, follow) {
  const link = document.createElement("a");
  link.className = "page-link";
  link.href = "#";
  link.title = title;
  link.addEventListener("click", (event) => {
    event.preventDefault();
    follow();
  });
  return link;
}

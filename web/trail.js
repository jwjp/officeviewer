// Where the reader was before following a link or an entry of the contents.
const MAX_PLACES = 50;

/** `view` has `place()` and `setPlace(place)`. `report` learns whether there is a way back. */
export class Trail {
  places = [];

  constructor(view, report = () => {}) {
    this.view = view;
    this.report = report;
  }

  /** Call before a jump. */
  mark() {
    this.places.push(this.view.place());
    if (this.places.length > MAX_PLACES) this.places.shift();
    this.report({ possible: true });
  }

  back() {
    const place = this.places.pop();
    if (place === undefined) return;
    this.view.setPlace(place);
    this.report({ possible: this.places.length > 0 });
  }
}

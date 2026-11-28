/*************************************************************
Zooming
The rules for zooming and panning the graph, kept apart from the
drawing so they can be tested without a browser. draw.js hands them
to d3.zoom.
*************************************************************/

// From the whole graph (1) to 8 times bigger; each + or − button press is 1.5 times
export const ZOOM_LIMITS = Object.freeze({ min: 1, max: 8, step: 1.5 })

/*************************************************************
shouldZoom(event)
Functionality: Which mouse and touch events zoom or pan the graph
  (d3.zoom's filter). A plain mouse wheel scrolls the page as usual,
  instead of getting stuck zooming the graph: only Ctrl (or Cmd) with
  the wheel zooms, which is also what a trackpad pinch sends. Dragging
  with the main button or a finger pans; other mouse buttons, and
  Ctrl+click (a right click on a Mac), don't.
*************************************************************/
export function shouldZoom (event) {
  if (event.type === 'wheel') return event.ctrlKey || event.metaKey
  return !event.ctrlKey && !event.button
}

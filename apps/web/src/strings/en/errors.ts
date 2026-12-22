export const errors = {
  disconnected: "The server cannot be reached. Check that it is running, then try again.",
  unreadable: "The server sent something this page does not understand. Reload the page; if it happens again, the server and the page may be different versions.",
  internal: "Something went wrong on the server. Try again; the container log has the details.",
  unknown: "Something went wrong in the page. Reload it and try again.",
  copy: "The browser did not allow copying. Select the text and copy it yourself.",
  render: "This page stopped working. Reload it to carry on; your conversations are kept on the server.",
  reload: "Reload the page",
} as const;

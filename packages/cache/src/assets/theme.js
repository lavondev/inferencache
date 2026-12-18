(function () {
  var el = document.documentElement;
  try {
    var k = "inferencache.theme";
    var s = localStorage.getItem(k);
    var t = s === "light" || s === "dark" ? s : "dark";
    el.setAttribute("data-theme", t);
    el.classList.toggle("dark", t === "dark");
    el.classList.toggle("light", t === "light");
    el.style.colorScheme = t;
  } catch {
    el.setAttribute("data-theme", "dark");
    el.classList.add("dark");
    el.classList.remove("light");
    el.style.colorScheme = "dark";
  }
})();

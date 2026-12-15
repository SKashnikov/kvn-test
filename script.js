/**
 * КВН — подсчёт оценок.
 * 4 команды, 5 членов жюри, оценка по 5-балльной шкале.
 * Средний балл считается автоматически, ниже строится турнирная таблица.
 */
(function () {
  "use strict";

  var TEAM_COUNT = 4;
  var JURY_COUNT = 5;
  var MAX_SCORE = 5;

  var DEFAULT_TEAMS = [
    "Сборная мечты",
    "Весёлые ребята",
    "Оптимисты",
    "Новые голоса"
  ];

  var scoreBody = document.getElementById("scoreBody");
  var scoreGrid = document.getElementById("scoreGrid");
  var standingsBody = document.getElementById("standingsBody");
  var resetBtn = document.getElementById("resetBtn");
  var statusLine = document.getElementById("statusLine");

  var state = createInitialState();

  /** Начальное состояние: названия команд и пустые оценки жюри. */
  function createInitialState() {
    var teams = [];
    for (var i = 0; i < TEAM_COUNT; i++) {
      teams.push({
        name: DEFAULT_TEAMS[i] || "Команда " + (i + 1),
        scores: new Array(JURY_COUNT).fill(null)
      });
    }
    return { teams: teams };
  }

  /** Форматирование среднего балла: 2 знака после запятой. */
  function formatAverage(value) {
    return value.toFixed(2);
  }

  /** Средний балл команды или null, если оценки ещё не выставлены. */
  function averageOf(team) {
    var filled = team.scores.filter(function (s) {
      return typeof s === "number";
    });
    if (filled.length === 0) {
      return null;
    }
    var sum = filled.reduce(function (acc, s) {
      return acc + s;
    }, 0);
    return sum / filled.length;
  }

  /** Создать выпадающий список оценок 1..5 с пустым значением. */
  function createScoreSelect(teamIndex, juryIndex, value) {
    var select = document.createElement("select");
    select.className = "score-select";
    select.setAttribute("aria-label", "Оценка жюри №" + (juryIndex + 1) + " для команды " + (teamIndex + 1));

    var emptyOption = document.createElement("option");
    emptyOption.value = "";
    emptyOption.textContent = "—";
    select.appendChild(emptyOption);

    for (var score = 1; score <= MAX_SCORE; score++) {
      var option = document.createElement("option");
      option.value = String(score);
      option.textContent = String(score);
      select.appendChild(option);
    }

    select.value = value === null || value === undefined ? "" : String(value);

    select.addEventListener("change", function () {
      var parsed = select.value === "" ? null : Number(select.value);
      state.teams[teamIndex].scores[juryIndex] = parsed;
      updateSelectEmptyState(select, parsed);
      render();
    });

    updateSelectEmptyState(select, value);
    return select;
  }

  /** Подсветить "пустой" селект приглушённым цветом. */
  function updateSelectEmptyState(select, value) {
    if (value === null || value === undefined) {
      select.classList.add("is-empty");
    } else {
      select.classList.remove("is-empty");
    }
  }

  /** Построить заголовок таблицы оценок (столбцы жюри). */
  function renderHeader() {
    var headRow = scoreGrid.querySelector("thead tr");
    // Удаляем прежние столбцы жюри, оставляя "Команда" и "Средний балл".
    var cells = Array.prototype.slice.call(headRow.children);
    cells.forEach(function (cell) {
      if (!cell.classList.contains("grid__team-col") && !cell.classList.contains("grid__avg-col")) {
        headRow.removeChild(cell);
      }
    });

    var avgHeader = headRow.querySelector(".grid__avg-col");
    for (var j = 0; j < JURY_COUNT; j++) {
      var th = document.createElement("th");
      th.textContent = "Жюри " + (j + 1);
      headRow.insertBefore(th, avgHeader);
    }
  }

  /** Построить таблицу ввода оценок. */
  function renderScoreTable() {
    scoreBody.innerHTML = "";

    state.teams.forEach(function (team, teamIndex) {
      var row = document.createElement("tr");

      // Название команды (редактируемое).
      var nameCell = document.createElement("td");
      nameCell.className = "team-name";

      var badge = document.createElement("span");
      badge.className = "team-name__badge";
      badge.textContent = String(teamIndex + 1);

      var input = document.createElement("input");
      input.type = "text";
      input.className = "team-name__text";
      input.value = team.name;
      input.setAttribute("aria-label", "Название команды " + (teamIndex + 1));
      input.addEventListener("input", function () {
        state.teams[teamIndex].name = input.value.trim() === "" ? "Команда " + (teamIndex + 1) : input.value;
        renderStandings();
      });

      nameCell.appendChild(badge);
      nameCell.appendChild(input);
      row.appendChild(nameCell);

      // Оценки жюри.
      for (var j = 0; j < JURY_COUNT; j++) {
        var scoreCell = document.createElement("td");
        scoreCell.style.textAlign = "center";
        scoreCell.appendChild(createScoreSelect(teamIndex, j, team.scores[j]));
        row.appendChild(scoreCell);
      }

      // Средний балл.
      var avgCell = document.createElement("td");
      avgCell.className = "avg-cell";
      var avg = averageOf(team);
      var avgValue = document.createElement("span");
      avgValue.className = "avg-value";
      if (avg === null) {
        avgValue.classList.add("is-empty");
        avgValue.textContent = "—";
      } else {
        avgValue.textContent = formatAverage(avg);
      }
      avgCell.appendChild(avgValue);
      row.appendChild(avgCell);

      scoreBody.appendChild(row);
    });
  }

  /** Построить турнирную таблицу (сортировка по среднему баллу). */
  function renderStandings() {
    standingsBody.innerHTML = "";

    var rows = state.teams.map(function (team, index) {
      return {
        index: index,
        name: team.name,
        avg: averageOf(team)
      };
    });

    rows.sort(function (a, b) {
      if (a.avg === null && b.avg === null) {
        return a.index - b.index;
      }
      if (a.avg === null) {
        return 1;
      }
      if (b.avg === null) {
        return -1;
      }
      if (b.avg !== a.avg) {
        return b.avg - a.avg;
      }
      return a.index - b.index;
    });

    var hasAny = rows.some(function (r) {
      return r.avg !== null;
    });

    var currentRank = 0;
    var prevAvg = null;

    rows.forEach(function (item, position) {
      var tr = document.createElement("tr");

      // Определяем место (с учётом ничьих).
      if (item.avg === null) {
        currentRank = 0;
      } else if (prevAvg !== null && Math.abs(item.avg - prevAvg) < 1e-9) {
        // место не меняется — та же ничья
      } else {
        currentRank = position + 1;
        prevAvg = item.avg;
      }

      if (hasAny && currentRank === 1) {
        tr.classList.add("is-leader");
      }

      // Место.
      var rankCell = document.createElement("td");
      rankCell.className = "standings__rank-col";
      if (item.avg === null) {
        var dash = document.createElement("span");
        dash.className = "rank";
        dash.textContent = "—";
        rankCell.appendChild(dash);
      } else {
        var rank = document.createElement("span");
        rank.className = "rank" + (currentRank <= 3 ? " rank--" + currentRank : "");
        rank.textContent = String(currentRank);
        rankCell.appendChild(rank);
      }
      tr.appendChild(rankCell);

      // Название команды.
      var nameCell = document.createElement("td");
      nameCell.textContent = item.name;
      tr.appendChild(nameCell);

      // Средний балл.
      var scoreCell = document.createElement("td");
      scoreCell.className = "standings__num-col standings__score";
      scoreCell.textContent = item.avg === null ? "—" : formatAverage(item.avg);
      tr.appendChild(scoreCell);

      standingsBody.appendChild(tr);
    });

    updateStatus(rows, hasAny);
  }

  /** Обновить строку состояния под таблицами. */
  function updateStatus(rows, hasAny) {
    if (!hasAny) {
      statusLine.textContent = "Заполните оценки жюри — таблица обновится автоматически.";
      return;
    }
    var leader = rows[0];
    statusLine.textContent =
      "Лидер: " + leader.name + " — " + formatAverage(leader.avg) + " балла.";
  }

  /** Полная перерисовка. */
  function render() {
    renderScoreTable();
    renderStandings();
  }

  /** Сброс всех оценок и названий команд. */
  function resetAll() {
    state = createInitialState();
    renderScoreTable();
    renderStandings();
  }

  resetBtn.addEventListener("click", resetAll);

  renderHeader();
  render();
})();

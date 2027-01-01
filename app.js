// ============================================
// Workout Tracker Application
// ============================================

class WorkoutTracker {
  constructor() {
    this.workouts = [];
    this.sessions = [];
    this.workoutHistory = [];
    this.exerciseLibrary = []; // Master list of all available exercises
    this.collections = []; // User-defined workout folders/tags
    this.activeCollectionId = null; // null = All
    this.weeklyCollectionId = Number(localStorage.getItem("weeklyCollectionId")) || 108;
    this.weeklyOffset = 0;
    this.quotes = [];
    this.currentWorkout = null;
    this.currentExercise = null;
    this.activeSessionDrafts = {};
    this.pairMode = false;
    this.selectedExercises = [];
    this.pairedExercises = null;
    this.onboardingStep = 0;
    this.onboardingSteps = [];
    this.onboardingFocusElement = null;
    this.dailyQuoteExpanded = false;
    this.selectedHistoryId = null;
    this.latestShareDataUrl = null;
    this.currentSession = null;
    this.exerciseLibraryFilters = { search: "", muscles: new Set() };
    this.exerciseLibrarySort =
      localStorage.getItem("exerciseLibrarySort") || "alpha";
    this.workoutManagerSort =
      localStorage.getItem("workoutManagerSort") || "favorite";
    this.workoutFilters = new Set();
    this.workoutSearchTerm = "";
    this.favoriteFilterOnly =
      JSON.parse(localStorage.getItem("favoriteFilterOnly")) || false;
    this.quoteStartDate = new Date("2024-01-01T00:00:00");
    this.warmupAdded = false;

    // Google Sheets sync
    this.googleSheetsUrl = localStorage.getItem("googleSheetsUrl") || "";
    this.googleSheetsAutoSync =
      JSON.parse(localStorage.getItem("googleSheetsAutoSync")) || false;
    this.sheetsIsSyncing = false;

    // Google Drive sync
    this.DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
    this.DRIVE_FILE_NAME = "workout-tracker-data.json";
    this.driveClientId = localStorage.getItem("driveClientId") || "";
    this.driveDeviceId =
      localStorage.getItem("driveDeviceId") ||
      (() => {
        const id =
          (typeof crypto !== "undefined" && crypto.randomUUID
            ? crypto.randomUUID()
            : "dev-" + Date.now() + "-" + Math.random().toString(36).slice(2));
        localStorage.setItem("driveDeviceId", id);
        return id;
      })();
    this.driveDeviceName = localStorage.getItem("driveDeviceName") || "";
    // Both default to on: once Drive is connected, syncing should just happen.
    this.driveAutoSync =
      JSON.parse(localStorage.getItem("driveAutoSync") ?? "true") !== false;
    this.driveAutoPull =
      JSON.parse(localStorage.getItem("driveAutoPull") ?? "true") !== false;
    this.driveLastPush = localStorage.getItem("driveLastPush") || "";
    this.driveLastPull = localStorage.getItem("driveLastPull") || "";
    this.driveLastLocalChange =
      localStorage.getItem("driveLastLocalChange") || "";
    this.driveLastRemoteDevice =
      localStorage.getItem("driveLastRemoteDevice") || "";
    this.driveAccessToken = DriveAuth.token();
    this.driveRemoteInfo = null;
    this.driveIsBusy = false;
    this.driveGisReady = false;

    this.init();
  }

  async init() {
    await this.loadWorkouts();
    await this.loadQuotes();
    this.loadSessions();
    this.loadActiveSessionDrafts();
    this.loadWorkoutHistory();
    this.loadUserName();
    this.loadTheme();
    this.setupEventListeners();
    this.setupExerciseLibraryFilters();
    this.setupManagementSorts();
    this.setupWorkoutFilters();
    this.setupCollectionFilterBar();
    this.setupCollectionsManager();
    this.renderCollectionFilterBar();
    this.renderWorkoutList();
    this.renderActivityOverview();
    this.renderWorkoutOverview();
    this.setupOnboarding();
    this.updateCurrentDate();
    this.initializeDailyQuoteCard();
    this.updateLayoutOffsets();
    this.autoResizeExerciseTitles();
  }

  // ============================================
  // Data Loading
  // ============================================

  async loadWorkouts() {
    try {
      const response = await fetch("data/exercises.json");
      const data = await response.json();

      // Load from localStorage if available
      const storedWorkouts = localStorage.getItem("workouts");
      let newWorkouts = [];
      let updatedWorkouts = [];
      let workoutsUpdated = false;
      if (storedWorkouts) {
        this.workouts = JSON.parse(storedWorkouts);

        // Merge any new workouts from exercises.json that don't exist locally
        const existingIds = new Set(this.workouts.map((w) => w.id));
        newWorkouts = (data.workouts || []).filter(
          (w) => !existingIds.has(w.id),
        );
        if (newWorkouts.length > 0) {
          this.workouts.push(...newWorkouts);
          workoutsUpdated = true;
        }

        const workoutsById = new Map(
          this.workouts.map((workout, index) => [workout.id, index]),
        );
        (data.workouts || []).forEach((seedWorkout) => {
          const localIndex = workoutsById.get(seedWorkout.id);
          if (
            localIndex === undefined ||
            !seedWorkout.seed_version ||
            seedWorkout.seed_version <=
              (this.workouts[localIndex].seed_version || 0)
          ) {
            return;
          }

          const localWorkout = this.workouts[localIndex];
          this.workouts[localIndex] = {
            ...seedWorkout,
            favorite: localWorkout.favorite ?? seedWorkout.favorite ?? false,
          };
          updatedWorkouts.push(seedWorkout);
          workoutsUpdated = true;
        });

        if (updatedWorkouts.length > 0) {
          const storedDrafts = localStorage.getItem("activeSessionDrafts");
          if (storedDrafts) {
            try {
              const drafts = JSON.parse(storedDrafts);
              updatedWorkouts.forEach((workout) => {
                if (drafts[workout.id]) {
                  drafts[workout.id].userModifiedExercises = false;
                }
              });
              localStorage.setItem("activeSessionDrafts", JSON.stringify(drafts));
            } catch (error) {
              console.error("Error updating workout session drafts:", error);
            }
          }
        }

        // NOTE: we intentionally do NOT merge seed exercises back into
        // existing local workouts. Doing so would silently re-add any
        // exercises the user removed via the edit flow. Users who want
        // the latest seed content can delete the workout and let the
        // new one come through on next load.

        if (workoutsUpdated) {
          this.saveWorkouts();
        }
      } else {
        this.workouts = data.workouts;
        this.saveWorkouts();
      }

      // Ensure newer metadata fields exist
      this.workouts = this.workouts.map((workout, index) => ({
        favorite: false,
        ...workout,
        id: workout.id || index + 1,
      }));

      // Load or build exercise library
      const storedLibrary = localStorage.getItem("exerciseLibrary");
      if (storedLibrary) {
        this.exerciseLibrary = JSON.parse(storedLibrary);
      } else {
        this.buildExerciseLibrary();
      }

      // Merge new exercises from any workouts added above
      const workoutsWithNewExercises = [...newWorkouts, ...updatedWorkouts];
      if (workoutsWithNewExercises.length > 0) {
        let libraryChanged = false;
        workoutsWithNewExercises.forEach((workout) => {
          (workout.exercises || []).forEach((exercise) => {
            if (
              !this.exerciseLibrary.some(
                (e) => e.name.toLowerCase() === exercise.name.toLowerCase(),
              )
            ) {
              this.exerciseLibrary.push({
                name: exercise.name,
                muscle_group: exercise.muscle_group,
                sets: exercise.sets,
                reps: exercise.reps,
                weight_kg: exercise.weight_kg,
                notes: exercise.notes,
                form_notes: exercise.form_notes,
                form_video: exercise.form_video,
              });
              libraryChanged = true;
            }
          });
        });
        if (libraryChanged) {
          this.saveExerciseLibrary();
        }
      }

      // Load or seed collections (workout folders)
      this.loadCollections(data.collections || []);
    } catch (error) {
      console.error("Error loading workouts:", error);
      this.workouts = [];
      this.exerciseLibrary = [];
      this.collections = [];
    }
  }

  loadCollections(seedCollections = []) {
    const storedCollections = localStorage.getItem("workoutCollections");
    if (storedCollections) {
      try {
        this.collections = JSON.parse(storedCollections);
      } catch (err) {
        console.error("Error parsing collections:", err);
        this.collections = [];
      }

      // Merge any new seed collections not already present locally.
      const existingIds = new Set(this.collections.map((c) => c.id));
      const additions = (seedCollections || []).filter(
        (c) => !existingIds.has(c.id),
      );
      this.collections.push(...additions);
      let revised = false;
      (seedCollections || []).forEach((seed) => {
        const collection = this.collections.find((c) => c.id === seed.id);
        if (
          !seed.seed_version ||
          seed.seed_version <= (collection.seed_version || 0)
        ) {
          return;
        }

        collection.workoutIds = [
          ...new Set([...(collection.workoutIds || []), ...seed.workoutIds]),
        ];
        collection.description = seed.description;
        if (!collection.weeklyGoals && seed.weeklyGoals) {
          collection.weeklyGoals = structuredClone(seed.weeklyGoals);
        }
        collection.seed_version = seed.seed_version;
        revised = true;
      });
      if (additions.length > 0 || revised) {
        this.saveCollections();
      }
    } else {
      this.collections = (seedCollections || []).map((c) => ({ ...c }));
      if (this.collections.length > 0) {
        this.saveCollections();
      }
    }

    // Normalise: every collection needs an id, name, and workoutIds array.
    this.collections = this.collections.map((c, index) => ({
      ...c,
      id: c.id || Date.now() + index,
      name: c.name || "Untitled collection",
      color: c.color || "#8566b3",
      description: c.description || "",
      workoutIds: Array.isArray(c.workoutIds) ? c.workoutIds.slice() : [],
    }));

    // Prune workoutIds that no longer exist.
    const validIds = new Set(this.workouts.map((w) => w.id));
    let pruned = false;
    this.collections.forEach((collection) => {
      const before = collection.workoutIds.length;
      collection.workoutIds = collection.workoutIds.filter((id) =>
        validIds.has(id),
      );
      if (collection.workoutIds.length !== before) pruned = true;
    });
    if (pruned) this.saveCollections();

    // Restore last active collection selection (if valid).
    const stored = localStorage.getItem("activeCollectionId");
    if (stored && stored !== "null") {
      const id = Number(stored);
      if (this.collections.some((c) => c.id === id)) {
        this.activeCollectionId = id;
      }
    }
  }

  saveCollections() {
    localStorage.setItem(
      "workoutCollections",
      JSON.stringify(this.collections),
    );
    this._markLocalChange();
  }

  getCollectionsForWorkout(workoutId) {
    return this.collections.filter((c) => c.workoutIds.includes(workoutId));
  }

  setActiveCollection(id) {
    this.activeCollectionId = id;
    if (id === null || id === undefined) {
      localStorage.removeItem("activeCollectionId");
    } else {
      localStorage.setItem("activeCollectionId", String(id));
    }
  }

  toggleWorkoutInCollection(collectionId, workoutId) {
    const collection = this.collections.find((c) => c.id === collectionId);
    if (!collection) return false;
    const idx = collection.workoutIds.indexOf(workoutId);
    if (idx === -1) {
      collection.workoutIds.push(workoutId);
    } else {
      collection.workoutIds.splice(idx, 1);
    }
    this.saveCollections();
    return idx === -1;
  }

  createCollection(name, color = "#8566b3", description = "") {
    const trimmed = (name || "").trim();
    if (!trimmed) return null;
    if (
      this.collections.some(
        (c) => c.name.toLowerCase() === trimmed.toLowerCase(),
      )
    ) {
      return null;
    }
    const collection = {
      id: Date.now(),
      name: trimmed,
      color,
      description: (description || "").trim(),
      workoutIds: [],
    };
    this.collections.push(collection);
    this.saveCollections();
    return collection;
  }

  updateCollection(collectionId, updates) {
    const collection = this.collections.find((c) => c.id === collectionId);
    if (!collection) return false;
    if (updates.name !== undefined)
      collection.name = (updates.name || "").trim() || collection.name;
    if (updates.color !== undefined) collection.color = updates.color;
    if (updates.description !== undefined)
      collection.description = (updates.description || "").trim();
    this.saveCollections();
    return true;
  }

  deleteCollection(collectionId) {
    const collection = this.collections.find((c) => c.id === collectionId);
    if (!collection) return false;
    this.collections = this.collections.filter((c) => c.id !== collectionId);
    this.saveCollections();
    if (this.activeCollectionId === collectionId) {
      this.setActiveCollection(null);
    }
    return true;
  }

  async loadQuotes() {
    try {
      const response = await fetch("data/quotes.json");
      const data = await response.json();
      this.quotes = data.quotes || [];
    } catch (error) {
      console.error("Error loading quotes:", error);
      this.quotes = [];
    }
  }

  buildExerciseLibrary() {
    const exerciseMap = new Map();

    // Collect all unique exercises from all workouts
    this.workouts.forEach((workout) => {
      workout.exercises.forEach((exercise) => {
        if (!exerciseMap.has(exercise.name)) {
          exerciseMap.set(exercise.name, {
            name: exercise.name,
            muscle_group: exercise.muscle_group,
            sets: exercise.sets,
            reps: exercise.reps,
            weight_kg: exercise.weight_kg,
            notes: exercise.notes,
            form_notes: exercise.form_notes,
            form_video: exercise.form_video,
          });
        }
      });
    });

    this.exerciseLibrary = Array.from(exerciseMap.values());
    this.saveExerciseLibrary();
  }

  saveWorkouts() {
    localStorage.setItem("workouts", JSON.stringify(this.workouts));
    this._markLocalChange();
  }

  saveExerciseLibrary() {
    localStorage.setItem(
      "exerciseLibrary",
      JSON.stringify(this.exerciseLibrary),
    );
    this._markLocalChange();
  }

  loadSessions() {
    const stored = localStorage.getItem("workoutSessions");
    this.sessions = stored ? JSON.parse(stored) : [];
  }

  saveSessions() {
    localStorage.setItem("workoutSessions", JSON.stringify(this.sessions));
    this._markLocalChange();
  }

  loadActiveSessionDrafts() {
    const stored = localStorage.getItem("activeSessionDrafts");
    this.activeSessionDrafts = stored ? JSON.parse(stored) : {};
  }

  saveActiveSessionDrafts() {
    localStorage.setItem(
      "activeSessionDrafts",
      JSON.stringify(this.activeSessionDrafts || {}),
    );
    // Intentionally NOT marking local change — drafts churn per keystroke.
  }

  loadWorkoutHistory() {
    const stored = localStorage.getItem("workoutHistory");
    this.workoutHistory = stored ? JSON.parse(stored) : [];
    this.workoutHistory.sort(
      (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
    );
  }

  saveWorkoutHistory() {
    localStorage.setItem("workoutHistory", JSON.stringify(this.workoutHistory));
    this._markLocalChange();
  }

  loadUserName() {
    const userName = localStorage.getItem("userName");
    const nameDisplay = document.getElementById("userNameDisplay");
    const possessive = document.getElementById("titlePossessive");
    if (userName) {
      nameDisplay.textContent = userName;
      nameDisplay.classList.remove("is-default");
      possessive.classList.remove("hidden");
    } else {
      nameDisplay.classList.add("is-default");
      possessive.classList.add("hidden");
    }
  }

  saveUserName(name) {
    localStorage.setItem("userName", name);
  }

  loadTheme() {
    const theme = localStorage.getItem("theme") || "dark";
    if (theme === "light") {
      document.body.classList.add("light-mode");
      this.updateThemeToggle(true);
    } else {
      this.updateThemeToggle(false);
    }
  }

  getLocalDateKey(date = new Date()) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  isToday(dateString) {
    if (!dateString) return false;
    return (
      this.getLocalDateKey(new Date(dateString)) === this.getLocalDateKey()
    );
  }

  toggleTheme() {
    const isLight = document.body.classList.toggle("light-mode");
    localStorage.setItem("theme", isLight ? "light" : "dark");
    this.updateThemeToggle(isLight);
  }

  updateThemeToggle(isLight) {
    const toggleConfigs = [
      {
        dark: "themeIconDark",
        light: "themeIconLight",
        text: "themeToggleText",
      },
      {
        dark: "mobileThemeIconDark",
        light: "mobileThemeIconLight",
        text: "mobileThemeToggleText",
      },
    ];

    toggleConfigs.forEach(({ dark, light, text }) => {
      const darkIcon = document.getElementById(dark);
      const lightIcon = document.getElementById(light);
      const toggleText = document.getElementById(text);

      if (!darkIcon || !lightIcon || !toggleText) return;

      if (isLight) {
        darkIcon.classList.add("hidden");
        lightIcon.classList.remove("hidden");
        toggleText.textContent = "Dark";
      } else {
        darkIcon.classList.remove("hidden");
        lightIcon.classList.add("hidden");
        toggleText.textContent = "Light";
      }
    });

    ["themeToggleBtn", "mobileThemeToggleBtn"].forEach((id) => {
      const button = document.getElementById(id);
      if (button) {
        button.setAttribute("aria-pressed", isLight);
      }
    });
  }

  bindButtons(buttonIds, handler) {
    buttonIds.forEach((id) => {
      const button = document.getElementById(id);
      if (button) {
        button.addEventListener("click", handler);
      }
    });
  }

  // ============================================
  // Event Listeners
  // ============================================

  setupEventListeners() {
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        this.renderWeeklyProgramme();
        this._driveOnResume();
      } else if (this._driveAutoTimer) {
        // Leaving with an upload still waiting: send it now.
        this._driveAutoSyncNow();
      }
    });
    window.addEventListener("focus", () => this.renderWeeklyProgramme());

    // Theme toggle
    this.bindButtons(["themeToggleBtn", "mobileThemeToggleBtn"], () => {
      this.toggleTheme();
    });

    // Delegated haptic feedback for primary-touch interactions on mobile.
    // Silent no-op on desktop and on browsers that don't implement the API.
    document.addEventListener(
      "pointerdown",
      (event) => {
        if (event.pointerType !== "touch") return;
        const target = event.target.closest(
          ".btn-primary, .workout-card, .exercise-item, .favorite-toggle, " +
          ".mobile-nav-btn, .collection-chip, .management-tab, " +
          ".btn-increment, .btn-decrement",
        );
        if (target && !target.disabled) {
          this.haptic(6);
        }
      },
      { passive: true },
    );

    let scrollEndTimer = null;
    window.addEventListener(
      "scroll",
      () => {
        document.body.classList.add("is-scrolling");
        if (scrollEndTimer) window.clearTimeout(scrollEndTimer);
        scrollEndTimer = window.setTimeout(() => {
          document.body.classList.remove("is-scrolling");
        }, 140);
      },
      { passive: true },
    );

    // Daily quote - no interactions needed

    // Workout search
    const workoutSearchInput = document.getElementById("workoutSearchInput");
    if (workoutSearchInput) {
      workoutSearchInput.addEventListener("input", (event) => {
        this.workoutSearchTerm = event.target.value.toLowerCase().trim();
        this.renderWorkoutList();
      });
    }

    // Navigation buttons
    document.getElementById("backToWorkouts").addEventListener("click", () => {
      this.showView("workoutListView");
    });

    document.getElementById("backToExercises").addEventListener("click", () => {
      this.pairedExercises = null;
      this.showExerciseList(this.currentWorkout);
    });

    // History empty-state CTA jumps back to the workout list
    const historyEmptyCta = document.getElementById("historyEmptyCta");
    if (historyEmptyCta) {
      historyEmptyCta.addEventListener("click", () => {
        this.showView("workoutListView");
      });
    }

    // Session form
    document.getElementById("sessionForm").addEventListener("submit", (e) => {
      e.preventDefault();
      this.saveSession();
    });

    document.getElementById("addSetBtn").addEventListener("click", () => {
      this.addSetRow();
    });

    document.getElementById("addWarmupBlock").addEventListener("click", () => {
      this.addWarmupSets();
    });

    this.bindButtons(["openSessionAddPanel"], () => {
      this.showSessionAddPanel();
    });

    this.bindButtons(["closeSessionAddPanel"], () => {
      this.hideSessionAddPanel();
    });

    const sessionAddSearch = document.getElementById("sessionAddSearch");
    if (sessionAddSearch) {
      sessionAddSearch.addEventListener("input", () => {
        this.renderSessionAddList();
      });
    }

    const notesToggle = document.getElementById("workoutNotesToggle");
    if (notesToggle) {
      notesToggle.addEventListener("click", () => this.toggleWorkoutNotes());
    }

    // Pair mode
    document.getElementById("pairModeToggle").addEventListener("click", () => {
      this.togglePairMode();
    });

    // Paired exercise controls
    document
      .getElementById("pairedAddSetBtn1")
      .addEventListener("click", () => {
        this.addPairedSetRow(1);
      });

    document
      .getElementById("pairedAddSetBtn2")
      .addEventListener("click", () => {
        this.addPairedSetRow(2);
      });

    document
      .getElementById("savePairedSessionBtn")
      .addEventListener("click", () => {
        this.savePairedSession();
      });

    // Export/Import functionality
    this.bindButtons(["exportDataBtn", "mobileExportDataBtn"], () => {
      this.exportData();
    });

    this.bindButtons(["importDataBtn", "mobileImportDataBtn"], () => {
      document.getElementById("fileInput").click();
    });

    const fileInput = document.getElementById("fileInput");
    if (fileInput) {
      fileInput.addEventListener("change", (e) => {
        this.importData(e);
      });
    }

    this.bindButtons(["historyBtn", "mobileHistoryBtn"], () => {
      this.openHistoryView();
    });

    const backToDashboard = document.getElementById("backToDashboard");
    if (backToDashboard) {
      backToDashboard.addEventListener("click", () => {
        this.showView("workoutListView");
      });
    }

    // Bottom back button bar (mobile)
    const bottomBackBtn = document.getElementById("bottomBackBtn");
    if (bottomBackBtn) {
      bottomBackBtn.addEventListener("click", () => {
        this.handleBottomBackClick();
      });
    }

    const bottomActionBtn = document.getElementById("bottomActionBtn");
    if (bottomActionBtn) {
      bottomActionBtn.addEventListener("click", () => {
        this.handleBottomActionClick();
      });
    }

    const endWorkoutBtn = document.getElementById("endWorkoutBtn");
    if (endWorkoutBtn) {
      endWorkoutBtn.addEventListener("click", () => {
        this.endCurrentWorkoutSession();
      });
    }

    const shareWorkoutCardBtn = document.getElementById("shareWorkoutCardBtn");
    if (shareWorkoutCardBtn) {
      shareWorkoutCardBtn.addEventListener("click", () => {
        this.exportSelectedWorkoutShareCard();
      });
    }

    const copyShareLink = document.getElementById("copyShareLink");
    if (copyShareLink) {
      copyShareLink.addEventListener("click", () => {
        this.copySelectedWorkoutShareCard();
      });
    }

    window.addEventListener("resize", () => {
      this.updateLayoutOffsets();
      this.autoResizeExerciseTitles();
    });

    // iOS keyboard / dynamic toolbars change visualViewport, not window.
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", () => {
        this.updateLayoutOffsets();
      });
    }

    const exportSessionBtn = document.getElementById("exportSessionBtn");
    if (exportSessionBtn) {
      exportSessionBtn.addEventListener("click", () => {
        this.exportSelectedWorkoutSession();
      });
    }

    const exportSessionMdBtn = document.getElementById("exportSessionMdBtn");
    if (exportSessionMdBtn) {
      exportSessionMdBtn.addEventListener("click", () => {
        this.exportSelectedWorkoutSessionMarkdown();
      });
    }

    // Management view
    this.bindButtons(["manageBtn", "mobileManageBtn"], () => {
      this.showManagementView();
    });

    document
      .getElementById("closeManagementBtn")
      .addEventListener("click", () => {
        this.hideManagementView();
      });

    document
      .querySelector(".management-overlay")
      .addEventListener("click", () => {
        this.hideManagementView();
      });

    // Management tabs
    document.querySelectorAll(".management-tab").forEach((tab) => {
      tab.addEventListener("click", (e) => {
        this.switchManagementTab(e.target.dataset.tab);
      });
    });

    // Google Sheets sync tab
    this.setupSyncTabListeners();
    // Google Drive sync tab
    this.setupDriveSyncListeners();
    // Kick off optional silent auto-pull once the app has painted
    setTimeout(() => this._driveAutoOpenInit(), 1200);

    const generateCoachSummaryBtn = document.getElementById(
      "generateCoachSummaryBtn",
    );
    if (generateCoachSummaryBtn) {
      generateCoachSummaryBtn.addEventListener("click", () => {
        this.updateCoachSummaryOutput(true);
      });
    }

    const copyCoachSummaryBtn = document.getElementById("copyCoachSummaryBtn");
    if (copyCoachSummaryBtn) {
      copyCoachSummaryBtn.addEventListener("click", () => {
        this.copyCoachSummary();
      });
    }

    const downloadCoachSummaryBtn = document.getElementById(
      "downloadCoachSummaryBtn",
    );
    if (downloadCoachSummaryBtn) {
      downloadCoachSummaryBtn.addEventListener("click", () => {
        this.downloadCoachSummary();
      });
    }

    // Exercise creation
    document
      .getElementById("createExerciseForm")
      .addEventListener("submit", (e) => {
        e.preventDefault();
        this.createExercise();
      });

    // Workout creation
    document
      .getElementById("createWorkoutForm")
      .addEventListener("submit", (e) => {
        e.preventDefault();
        this.createWorkout();
      });

    const editWorkoutBtn = document.getElementById("editWorkoutBtn");
    if (editWorkoutBtn) {
      editWorkoutBtn.addEventListener("click", () => {
        if (!this.currentWorkout) return;
        this.editWorkout(this.currentWorkout.id);
      });
    }

    // Exercise filtering for create workout
    this.setupExerciseFiltering("exerciseSearchInput", "exerciseSelector");

    // Workout editing
    document
      .getElementById("closeEditWorkoutBtn")
      .addEventListener("click", () => {
        this.hideEditWorkoutModal();
      });

    document
      .getElementById("cancelEditWorkoutBtn")
      .addEventListener("click", () => {
        this.hideEditWorkoutModal();
      });

    document
      .querySelector("#editWorkoutModal .management-overlay")
      .addEventListener("click", () => {
        this.hideEditWorkoutModal();
      });

    document
      .getElementById("editWorkoutForm")
      .addEventListener("submit", (e) => {
        e.preventDefault();
        this.saveWorkoutEdit();
      });

    // Exercise editing
    document
      .getElementById("closeEditExerciseBtn")
      .addEventListener("click", () => {
        this.hideEditExerciseModal();
      });

    document
      .getElementById("cancelEditExerciseBtn")
      .addEventListener("click", () => {
        this.hideEditExerciseModal();
      });

    document
      .querySelector("#editExerciseModal .management-overlay")
      .addEventListener("click", () => {
        this.hideEditExerciseModal();
      });

    document
      .getElementById("editExerciseForm")
      .addEventListener("submit", (e) => {
        e.preventDefault();
        this.saveExerciseEdit();
      });

    // Exercise filtering for edit workout
    this.setupExerciseFiltering(
      "editExerciseSearchInput",
      "editExerciseSelector",
    );

    // User name editing
    const nameDisplay = document.getElementById("userNameDisplay");
    const possessive = document.getElementById("titlePossessive");
    nameDisplay.addEventListener("blur", () => {
      const name = nameDisplay.textContent.trim();
      if (name && name !== "My") {
        this.saveUserName(name);
        nameDisplay.classList.remove("is-default");
        possessive.classList.remove("hidden");
      } else {
        nameDisplay.textContent = "My";
        nameDisplay.classList.add("is-default");
        possessive.classList.add("hidden");
        localStorage.removeItem("userName");
      }
    });

    nameDisplay.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        nameDisplay.blur();
      }
    });

    // Workout name editing
    const workoutNameElement = document.getElementById("currentWorkoutName");
    workoutNameElement.addEventListener("blur", () => {
      const newName = workoutNameElement.textContent.trim();
      const workoutId = parseInt(workoutNameElement.dataset.workoutId);
      if (newName && workoutId) {
        const workout = this.workouts.find((w) => w.id === workoutId);
        if (workout && workout.name !== newName) {
          workout.name = newName;
          this.saveWorkouts();
          this.renderWorkoutList();
        }
      } else if (!newName && this.currentWorkout) {
        // Restore original name if empty
        workoutNameElement.textContent = this.currentWorkout.name;
      }
    });

    workoutNameElement.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        workoutNameElement.blur();
      }
    });

    // Header context title editing
    const headerContextTitle = document.getElementById("headerContextTitle");
    headerContextTitle.addEventListener("blur", () => {
      this.handleHeaderContextTitleBlur();
    });

    headerContextTitle.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        headerContextTitle.blur();
      }
    });

    // Onboarding wizard controls
    document.getElementById("onboardingNext").addEventListener("click", () => {
      this.advanceOnboarding();
    });

    document.getElementById("onboardingBack").addEventListener("click", () => {
      this.rewindOnboarding();
    });

    document.getElementById("onboardingSkip").addEventListener("click", () => {
      this.dismissOnboarding();
    });
  }

  initializeDailyQuoteCard() {
    this.renderDailyQuote();
  }

  setupExerciseFiltering(searchInputId, selectorId) {
    const searchInput = document.getElementById(searchInputId);
    const selector = document.getElementById(selectorId);

    // Search input filtering
    searchInput.addEventListener("input", () => {
      this.filterExercises(searchInputId, selectorId);
    });

    // Muscle group filter buttons
    const container = searchInput.closest(".form-group");
    const filterButtons = container.querySelectorAll(".muscle-filter-btn");

    filterButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const muscle = btn.dataset.muscle;

        if (muscle === "all") {
          // Toggle all on/off
          const allActive = btn.classList.contains("active");
          filterButtons.forEach((b) => {
            if (allActive) {
              b.classList.remove("active");
            } else {
              b.classList.add("active");
            }
          });
        } else {
          // Toggle individual muscle group
          btn.classList.toggle("active");

          // Update "All" button state
          const allBtn = container.querySelector('[data-muscle="all"]');
          const otherBtns = Array.from(filterButtons).filter(
            (b) => b.dataset.muscle !== "all",
          );
          const allOthersActive = otherBtns.every((b) =>
            b.classList.contains("active"),
          );

          if (allOthersActive) {
            allBtn.classList.add("active");
          } else {
            allBtn.classList.remove("active");
          }
        }

        this.filterExercises(searchInputId, selectorId);
      });
    });
  }

  setupExerciseLibraryFilters() {
    const searchInput = document.getElementById("exerciseLibrarySearch");
    const filterContainer = document.getElementById("exerciseLibraryFilters");

    if (!searchInput || !filterContainer) return;

    searchInput.addEventListener("input", (e) => {
      this.exerciseLibraryFilters.search = e.target.value.toLowerCase().trim();
      this.renderExerciseLibrary();
    });

    const filterButtons =
      filterContainer.querySelectorAll(".muscle-filter-btn");

    filterButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const muscle = btn.dataset.muscle;

        if (muscle === "all") {
          const allActive = btn.classList.contains("active");
          filterButtons.forEach((button) =>
            button.classList.toggle("active", !allActive),
          );
        } else {
          btn.classList.toggle("active");
          const allBtn = filterContainer.querySelector('[data-muscle="all"]');
          const otherBtns = Array.from(filterButtons).filter(
            (b) => b.dataset.muscle !== "all",
          );
          const allOthersActive = otherBtns.every((b) =>
            b.classList.contains("active"),
          );

          if (allOthersActive) {
            allBtn.classList.add("active");
          } else {
            allBtn.classList.remove("active");
          }
        }

        this.updateExerciseLibraryFilters(filterContainer);
      });
    });
  }

  updateExerciseLibraryFilters(filterContainer) {
    const activeMuscles = Array.from(
      filterContainer.querySelectorAll(".muscle-filter-btn.active"),
    )
      .filter((btn) => btn.dataset.muscle !== "all")
      .map((btn) => btn.dataset.muscle);

    this.exerciseLibraryFilters.muscles = new Set(activeMuscles);
    this.renderExerciseLibrary();
  }

  setupManagementSorts() {
    const exerciseSort = document.getElementById("exerciseLibrarySort");
    if (exerciseSort) {
      exerciseSort.value = this.exerciseLibrarySort;
      exerciseSort.addEventListener("change", (e) => {
        this.exerciseLibrarySort = e.target.value;
        localStorage.setItem("exerciseLibrarySort", this.exerciseLibrarySort);
        this.renderExerciseLibrary();
      });
    }

    const workoutSort = document.getElementById("workoutManagerSort");
    if (workoutSort) {
      workoutSort.value = this.workoutManagerSort;
      workoutSort.addEventListener("change", (e) => {
        this.workoutManagerSort = e.target.value;
        localStorage.setItem("workoutManagerSort", this.workoutManagerSort);
        this.renderWorkoutManager();
      });
    }
  }

  setupWorkoutFilters() {
    const filterContainer = document.getElementById("workoutFilters");
    const favoriteToggle = document.getElementById("favoritesOnlyToggle");

    if (!filterContainer) return;

    const filterButtons =
      filterContainer.querySelectorAll(".muscle-filter-btn");

    filterButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const muscle = btn.dataset.muscle;

        if (muscle === "all") {
          const allActive = btn.classList.contains("active");
          filterButtons.forEach((button) =>
            button.classList.toggle("active", !allActive),
          );
        } else {
          btn.classList.toggle("active");
          const allBtn = filterContainer.querySelector('[data-muscle="all"]');
          const otherBtns = Array.from(filterButtons).filter(
            (b) => b.dataset.muscle !== "all",
          );
          const allOthersActive = otherBtns.every((b) =>
            b.classList.contains("active"),
          );

          if (allOthersActive) {
            allBtn.classList.add("active");
          } else {
            allBtn.classList.remove("active");
          }
        }

        this.updateWorkoutFilters(filterContainer);
      });
    });

    if (favoriteToggle) {
      favoriteToggle.classList.toggle("active", this.favoriteFilterOnly);
      favoriteToggle.setAttribute("aria-pressed", this.favoriteFilterOnly);

      favoriteToggle.addEventListener("click", () => {
        this.favoriteFilterOnly = !this.favoriteFilterOnly;
        favoriteToggle.classList.toggle("active", this.favoriteFilterOnly);
        favoriteToggle.setAttribute("aria-pressed", this.favoriteFilterOnly);
        localStorage.setItem(
          "favoriteFilterOnly",
          JSON.stringify(this.favoriteFilterOnly),
        );
        this.updateWorkoutFilters(filterContainer);
      });
    }

    this.updateWorkoutFilters(filterContainer);
  }

  updateWorkoutFilters(filterContainer) {
    const activeMuscles = Array.from(
      filterContainer.querySelectorAll(".muscle-filter-btn.active"),
    )
      .filter((btn) => btn.dataset.muscle !== "all")
      .map((btn) => btn.dataset.muscle);

    this.workoutFilters = new Set(activeMuscles);
    this.updateMuscleFilterSummary(filterContainer);
    this.renderWorkoutList();
  }

  updateMuscleFilterSummary(filterContainer) {
    const el = document.getElementById("muscleFilterCount");
    if (!el) return;
    const allBtn = filterContainer.querySelector(
      '.muscle-filter-btn[data-muscle="all"]',
    );
    const total = filterContainer.querySelectorAll(
      '.muscle-filter-btn:not([data-muscle="all"])',
    ).length;
    const active = filterContainer.querySelectorAll(
      '.muscle-filter-btn.active:not([data-muscle="all"])',
    ).length;
    if (allBtn?.classList.contains("active") || active === total) {
      el.textContent = "All";
      el.classList.remove("is-narrowed");
    } else {
      el.textContent = `${active}/${total}`;
      el.classList.add("is-narrowed");
    }
  }

  // ============================================
  // Collection filter bar (workout list view)
  // ============================================

  setupCollectionFilterBar() {
    const bar = document.getElementById("collectionFilterBar");
    if (!bar) return;

    // Delegated click handler so we don't have to re-bind after each render.
    bar.addEventListener("click", (event) => {
      const chip = event.target.closest(".collection-chip");
      if (!chip) return;
      const value = chip.dataset.collectionId;
      if (value === "all" || value === undefined) {
        this.setActiveCollection(null);
      } else {
        const id = Number(value);
        this.setActiveCollection(
          this.activeCollectionId === id ? null : id,
        );
      }
      this.renderCollectionFilterBar();
      this.renderWorkoutList();
    });
  }

  renderCollectionFilterBar() {
    const bar = document.getElementById("collectionFilterBar");
    if (!bar) return;

    if (!this.collections || this.collections.length === 0) {
      bar.innerHTML = "";
      bar.classList.add("hidden");
      return;
    }

    bar.classList.remove("hidden");

    const chips = [];
    chips.push(
      `<button type="button" class="collection-chip collection-chip-all${
        this.activeCollectionId === null ? " active" : ""
      }" data-collection-id="all">All <span class="collection-chip-count">${this.workouts.length}</span></button>`,
    );

    this.collections.forEach((col) => {
      const count = col.workoutIds.filter((id) =>
        this.workouts.some((w) => w.id === id),
      ).length;
      const active = this.activeCollectionId === col.id ? " active" : "";
      chips.push(
        `<button type="button" class="collection-chip${active}" data-collection-id="${col.id}" style="--collection-color: ${col.color};" title="${this.escapeHtml(col.description || col.name)}"><span class="collection-chip-dot" aria-hidden="true"></span>${this.escapeHtml(col.name)} <span class="collection-chip-count">${count}</span></button>`,
      );
    });

    bar.innerHTML = `
      <div class="collection-filter-label">Training phase</div>
      <div class="collection-chip-row">${chips.join("")}</div>
    `;
  }

  // ============================================
  // Collections manager (Manage > Workouts tab)
  // ============================================

  setupCollectionsManager() {
    const createBtn = document.getElementById("createCollectionBtn");
    const nameInput = document.getElementById("newCollectionName");
    const colorInput = document.getElementById("newCollectionColor");
    const descInput = document.getElementById("newCollectionDescription");

    if (createBtn && nameInput) {
      createBtn.addEventListener("click", () => {
        const name = nameInput.value.trim();
        if (!name) {
          this.showSuccessMessage("Give your collection a name");
          return;
        }
        const created = this.createCollection(
          name,
          colorInput?.value || "#8566b3",
          descInput?.value || "",
        );
        if (!created) {
          this.showSuccessMessage("A collection with that name already exists");
          return;
        }
        nameInput.value = "";
        if (descInput) descInput.value = "";
        this.renderCollectionsManager();
        this.renderCollectionFilterBar();
        this.showSuccessMessage(`Collection "${created.name}" created`);
      });

      nameInput.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          createBtn.click();
        }
      });
    }

    // Delegated actions inside the manager list.
    const list = document.getElementById("collectionsManagerList");
    if (list) {
      list.addEventListener("click", (event) => {
        const action = event.target.closest("[data-collection-action]");
        if (!action) return;
        const item = action.closest(".collection-manager-item");
        const id = Number(item?.dataset.collectionId);
        const collection = this.collections.find((c) => c.id === id);
        if (!collection) return;

        const type = action.dataset.collectionAction;
        if (type === "rename") {
          const newName = prompt("Rename collection", collection.name);
          if (newName && newName.trim()) {
            this.updateCollection(id, { name: newName.trim() });
            this.renderCollectionsManager();
            this.renderCollectionFilterBar();
            this.renderWorkoutManager();
            this.renderWorkoutList();
          }
        } else if (type === "color") {
          // A native color input inside the action doubles as the picker.
          // No-op; handled by the "input" listener attached at render time.
        } else if (type === "delete") {
          if (
            confirm(
              `Delete collection "${collection.name}"? Workouts inside it are kept.`,
            )
          ) {
            this.deleteCollection(id);
            this.renderCollectionsManager();
            this.renderCollectionFilterBar();
            this.renderWorkoutManager();
            this.renderWorkoutList();
            this.showSuccessMessage(`Collection "${collection.name}" deleted`);
          }
        } else if (type === "toggle-workout") {
          const workoutId = Number(action.dataset.workoutId);
          const added = this.toggleWorkoutInCollection(id, workoutId);
          action.classList.toggle("active", added);
          this.renderCollectionFilterBar();
          this.renderWorkoutManager();
          this.renderWorkoutList();
        }
      });

      // Color pickers use "input" event, wire on demand at render time.
    }
  }

  renderCollectionsManager() {
    const list = document.getElementById("collectionsManagerList");
    const statsEl = document.getElementById("collectionsManagerStats");
    if (!list) return;

    if (statsEl) {
      const total = this.collections.length;
      statsEl.textContent = total
        ? `${total} collection${total === 1 ? "" : "s"}`
        : "";
    }

    if (!this.collections.length) {
      list.innerHTML = `
        <div class="management-empty">
          <p class="management-empty-title">No collections yet</p>
          <p class="management-empty-body">Collections are folders for grouping workouts (like training phases). Create one above.</p>
        </div>`;
      return;
    }

    list.innerHTML = "";

    this.collections.forEach((collection) => {
      const item = document.createElement("div");
      item.className = "collection-manager-item";
      item.dataset.collectionId = collection.id;
      item.style.setProperty("--collection-color", collection.color);

      const memberIds = new Set(collection.workoutIds);
      const memberCount = collection.workoutIds.filter((id) =>
        this.workouts.some((w) => w.id === id),
      ).length;

      const header = document.createElement("div");
      header.className = "collection-manager-header";

      const swatch = document.createElement("input");
      swatch.type = "color";
      swatch.className = "collection-color-picker";
      swatch.value = collection.color;
      swatch.setAttribute("aria-label", "Collection color");
      swatch.addEventListener("input", (event) => {
        const newColor = event.target.value;
        this.updateCollection(collection.id, { color: newColor });
        item.style.setProperty("--collection-color", newColor);
        this.renderCollectionFilterBar();
        this.renderWorkoutList();
      });

      const title = document.createElement("div");
      title.className = "collection-manager-title";
      title.innerHTML = `<span class="collection-manager-name">${this.escapeHtml(collection.name)}</span><span class="collection-manager-count">${memberCount} workout${memberCount === 1 ? "" : "s"}</span>`;

      const actions = document.createElement("div");
      actions.className = "collection-manager-actions";
      actions.innerHTML = `
        <button type="button" class="btn-secondary btn-sm" data-collection-action="rename">Rename</button>
        <button type="button" class="btn-delete" data-collection-action="delete">Delete</button>
      `;

      header.appendChild(swatch);
      header.appendChild(title);
      header.appendChild(actions);
      item.appendChild(header);

      if (collection.description) {
        const desc = document.createElement("p");
        desc.className = "collection-manager-description";
        desc.textContent = collection.description;
        item.appendChild(desc);
      }

      const workoutRow = document.createElement("div");
      workoutRow.className = "collection-workout-toggles";
      if (this.workouts.length === 0) {
        workoutRow.innerHTML = `<p class="collection-empty-hint">Create a workout first, then assign it here.</p>`;
      } else {
        this.workouts.forEach((workout) => {
          const chip = document.createElement("button");
          chip.type = "button";
          chip.className = `collection-workout-chip${memberIds.has(workout.id) ? " active" : ""}`;
          chip.dataset.collectionAction = "toggle-workout";
          chip.dataset.workoutId = workout.id;
          chip.textContent = workout.name;
          workoutRow.appendChild(chip);
        });
      }
      item.appendChild(workoutRow);

      list.appendChild(item);
    });
  }

  filterExercises(searchInputId, selectorId) {
    const searchInput = document.getElementById(searchInputId);
    const selector = document.getElementById(selectorId);
    const searchTerm = searchInput.value.toLowerCase().trim();

    // Get active muscle groups
    const container = searchInput.closest(".form-group");
    const activeFilters = Array.from(
      container.querySelectorAll(".muscle-filter-btn.active"),
    )
      .filter((btn) => btn.dataset.muscle !== "all")
      .map((btn) => btn.dataset.muscle);

    // Filter exercise items
    const items = selector.querySelectorAll(".exercise-selector-item");

    items.forEach((item) => {
      const label = item.querySelector("label").textContent.toLowerCase();
      const muscleGroup = item.dataset.muscleGroup;

      // Check search match
      const matchesSearch = label.includes(searchTerm);

      // Check muscle group match
      const matchesMuscle =
        activeFilters.length === 0 || activeFilters.includes(muscleGroup);

      // Show/hide item
      if (matchesSearch && matchesMuscle) {
        item.classList.remove("hidden");
      } else {
        item.classList.add("hidden");
      }
    });
  }

  // ============================================
  // View Management
  // ============================================

  showView(viewId) {
    const views = document.querySelectorAll(".view");
    views.forEach((view) => view.classList.add("hidden"));
    document.getElementById(viewId).classList.remove("hidden");
    if (viewId === "workoutListView") this.renderWeeklyProgramme();
    if (viewId === "exerciseListView") this.updateWorkoutNotesToggle();
    this.updateBottomBackBar(viewId);
    this.updateHeaderContextTitle();
    this.autoResizeExerciseTitles();
    this.updateLayoutOffsets();

    // Force scroll to top - use multiple approaches to ensure it works
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
    window.scrollTo(0, 0);
  }

  updateHeaderContextTitle() {
    const headerContextRow =
      document.getElementById("headerContextTitle")?.parentElement;
    const headerContextTitle = document.getElementById("headerContextTitle");
    const headerContextBadges = document.getElementById("headerContextBadges");

    if (!headerContextTitle || !headerContextRow) return;

    const setEditable = (mode, workoutId = null) => {
      headerContextTitle.contentEditable = "true";
      headerContextTitle.spellcheck = false;
      headerContextTitle.dataset.editMode = mode;
      if (workoutId) {
        headerContextTitle.dataset.workoutId = workoutId;
      } else {
        delete headerContextTitle.dataset.workoutId;
      }
      headerContextTitle.classList.add("header-context-title-editable");
    };

    const disableEditing = () => {
      headerContextTitle.contentEditable = "false";
      delete headerContextTitle.dataset.editMode;
      delete headerContextTitle.dataset.workoutId;
      headerContextTitle.classList.remove("header-context-title-editable");
    };

    const views = document.querySelectorAll(".view");
    let currentView = null;

    views.forEach((view) => {
      if (!view.classList.contains("hidden")) {
        currentView = view.id;
      }
    });

    if (currentView === "exerciseListView" && this.currentWorkout) {
      headerContextTitle.textContent = this.currentWorkout.name;
      headerContextBadges.innerHTML = "";
      headerContextRow.style.display = "flex";
      setEditable("workout", this.currentWorkout.id);
    } else if (currentView === "exerciseDetailView") {
      const exerciseName = document.getElementById("exerciseDetailName");
      const muscleGroup = document.getElementById("exerciseDetailMuscleGroup");

      if (exerciseName) {
        headerContextTitle.textContent = exerciseName.textContent;

        // Copy muscle badge to header
        if (muscleGroup && headerContextBadges) {
          headerContextBadges.innerHTML = muscleGroup.outerHTML;
        }

        headerContextRow.style.display = "flex";

        if (this.pairedExercises) {
          disableEditing();
        } else {
          setEditable("exercise");
        }
      }
    } else {
      headerContextRow.style.display = "none";
      disableEditing();
    }

    this.autoResizeExerciseTitles();
    this.updateLayoutOffsets();
  }

  autoResizeTitle(element, { maxLines = 2, minFontSize = 14 } = {}) {
    if (!element) return;

    const computed = window.getComputedStyle(element);
    const baseFontSize =
      parseFloat(element.dataset.originalFontSize) ||
      parseFloat(computed.fontSize);

    if (!element.dataset.originalFontSize) {
      element.dataset.originalFontSize = baseFontSize;
    }

    element.classList.remove("title-clamped");
    element.style.maxHeight = "none";
    element.style.fontSize = `${baseFontSize}px`;

    let currentSize = baseFontSize;
    let lineHeight = parseFloat(window.getComputedStyle(element).lineHeight);
    if (!lineHeight || Number.isNaN(lineHeight)) {
      lineHeight = currentSize * 1.2;
    }
    let maxHeight = lineHeight * maxLines;

    while (currentSize > minFontSize && element.scrollHeight > maxHeight + 1) {
      currentSize -= 1;
      element.style.fontSize = `${currentSize}px`;
      lineHeight = parseFloat(window.getComputedStyle(element).lineHeight);
      if (!lineHeight || Number.isNaN(lineHeight)) {
        lineHeight = currentSize * 1.2;
      }
      maxHeight = lineHeight * maxLines;
    }

    element.style.maxHeight = `${maxHeight}px`;

    if (element.scrollHeight > maxHeight + 1) {
      element.classList.add("title-clamped");
    }
  }

  autoResizeExerciseTitles() {
    const elements = [
      document.getElementById("headerContextTitle"),
      document.getElementById("exerciseDetailName"),
      document.getElementById("pairedExercise1Name"),
      document.getElementById("pairedExercise2Name"),
    ];

    elements.forEach((element) => {
      if (element) {
        this.autoResizeTitle(element, { maxLines: 2, minFontSize: 14 });
      }
    });
  }

  updateLayoutOffsets() {
    const header = document.querySelector(".app-header");
    const bottomNav = document.querySelector(".mobile-bottom-nav");
    const bottomBackBar = document.getElementById("bottomBackBar");
    const headerHeight = header?.getBoundingClientRect().height || 80;
    const bottomNavVisible =
      bottomNav && window.getComputedStyle(bottomNav).display !== "none";
    const bottomNavHeight = bottomNavVisible
      ? bottomNav.getBoundingClientRect().height
      : 0;
    const bottomBackHeight =
      bottomBackBar && !bottomBackBar.classList.contains("hidden")
        ? bottomBackBar.getBoundingClientRect().height
        : 0;
    const bottomPadding = Math.max(96, bottomNavHeight + bottomBackHeight + 24);

    document.documentElement.style.setProperty(
      "--app-header-height",
      `${headerHeight}px`,
    );
    document.documentElement.style.setProperty(
      "--app-bottom-padding",
      `${bottomPadding}px`,
    );
  }

  handleHeaderContextTitleBlur() {
    const headerContextTitle = document.getElementById("headerContextTitle");
    if (!headerContextTitle) return;

    const mode = headerContextTitle.dataset.editMode;
    const newName = headerContextTitle.textContent.trim();

    if (mode === "workout") {
      if (!this.currentWorkout) return;

      const workoutNameElement = document.getElementById("currentWorkoutName");

      if (!newName) {
        headerContextTitle.textContent = this.currentWorkout.name;
        if (workoutNameElement) {
          workoutNameElement.textContent = this.currentWorkout.name;
        }
        this.autoResizeExerciseTitles();
        return;
      }

      const workout = this.workouts.find(
        (w) => w.id === this.currentWorkout.id,
      );
      if (workout && workout.name !== newName) {
        workout.name = newName;
        this.currentWorkout.name = newName;

        if (workoutNameElement) {
          workoutNameElement.textContent = newName;
        }

        this.saveWorkouts();
        this.renderWorkoutList();
        this.renderExerciseList();
      }
      this.autoResizeExerciseTitles();
    } else if (mode === "exercise") {
      if (!this.currentExercise || this.pairedExercises) return;

      const originalName = this.currentExercise.name;
      const exerciseNameElement = document.getElementById("exerciseDetailName");

      if (!newName) {
        headerContextTitle.textContent = originalName;
        if (exerciseNameElement) {
          exerciseNameElement.textContent = originalName;
        }
        this.autoResizeExerciseTitles();
        return;
      }

      if (newName === originalName) return;

      const duplicateName = this.exerciseLibrary.some(
        (exercise) =>
          exercise.name.toLowerCase() === newName.toLowerCase() &&
          exercise.name !== originalName,
      );

      if (duplicateName) {
        alert("An exercise with this name already exists");
        headerContextTitle.textContent = originalName;
        if (exerciseNameElement) {
          exerciseNameElement.textContent = originalName;
        }
        this.autoResizeExerciseTitles();
        return;
      }

      const exercise = this.exerciseLibrary.find(
        (ex) => ex.name === originalName,
      );
      if (!exercise) return;

      exercise.name = newName;
      this.applyExerciseUpdates(originalName, exercise);

      if (this.currentExercise && this.currentExercise.name === originalName) {
        this.currentExercise =
          this.currentWorkout?.exercises.find(
            (ex) => ex.name === exercise.name,
          ) || exercise;
      }

      if (exerciseNameElement) {
        exerciseNameElement.textContent = newName;
      }
      headerContextTitle.textContent = newName;
      this.autoResizeExerciseTitles();
    }
  }

  updateBottomBackBar(viewId) {
    const bottomBackBar = document.getElementById("bottomBackBar");
    const bottomBackBtnText = document.getElementById("bottomBackBtnText");
    const bottomActionBtn = document.getElementById("bottomActionBtn");
    const bottomActionBtnText = document.getElementById("bottomActionBtnText");

    if (!bottomBackBar) return;

    const exerciseContext =
      viewId === "exerciseListView" || viewId === "exerciseDetailView";
    document.body.classList.toggle("exercise-context", exerciseContext);

    // Show back bar for non-main views
    if (viewId === "workoutListView") {
      bottomBackBar.classList.add("hidden");
      if (bottomActionBtn) bottomActionBtn.classList.add("hidden");
    } else if (viewId === "exerciseListView") {
      bottomBackBar.classList.remove("hidden");
      bottomBackBtnText.textContent = "Back to Workouts";
      if (bottomActionBtn) {
        bottomActionBtn.classList.remove("hidden");
        bottomActionBtnText.textContent = "Finish Workout";
      }
    } else if (viewId === "exerciseDetailView") {
      bottomBackBar.classList.remove("hidden");
      bottomBackBtnText.textContent = "Back to Exercises";
      if (bottomActionBtn) {
        bottomActionBtn.classList.remove("hidden");
        bottomActionBtnText.textContent = "Save Session";
      }
    } else if (viewId === "workoutHistoryView") {
      bottomBackBar.classList.remove("hidden");
      bottomBackBtnText.textContent = "Back to Dashboard";
      if (bottomActionBtn) bottomActionBtn.classList.add("hidden");
    } else {
      bottomBackBar.classList.add("hidden");
      if (bottomActionBtn) bottomActionBtn.classList.add("hidden");
    }
  }

  handleBottomBackClick() {
    const views = document.querySelectorAll(".view");
    let currentView = null;

    views.forEach((view) => {
      if (!view.classList.contains("hidden")) {
        currentView = view.id;
      }
    });

    if (currentView === "exerciseListView") {
      this.showView("workoutListView");
    } else if (currentView === "exerciseDetailView") {
      this.pairedExercises = null;
      this.showExerciseList(this.currentWorkout);
    } else if (currentView === "workoutHistoryView") {
      this.showView("workoutListView");
    }
  }

  handleBottomActionClick() {
    const views = document.querySelectorAll(".view");
    let currentView = null;

    views.forEach((view) => {
      if (!view.classList.contains("hidden")) {
        currentView = view.id;
      }
    });

    if (currentView === "exerciseListView") {
      // Trigger "Finish Workout" action
      const endWorkoutBtn = document.getElementById("endWorkoutBtn");
      if (endWorkoutBtn) {
        endWorkoutBtn.click();
      }
    } else if (currentView === "exerciseDetailView") {
      if (this.pairedExercises && this.pairedExercises.length === 2) {
        const savePairedBtn = document.getElementById("savePairedSessionBtn");
        if (savePairedBtn) {
          savePairedBtn.click();
        }
        return;
      }

      // Trigger "Save Session" action
      const saveSessionBtn = document.getElementById("saveSessionBtn");
      if (saveSessionBtn) {
        saveSessionBtn.click();
      }
    }
  }

  // ============================================
  // Workout List View
  // ============================================

  getProgrammeGoals(collection) {
    const availableIds = new Set(
      this.workouts.filter((workout) => collection.workoutIds.includes(workout.id))
        .map((workout) => workout.id),
    );
    const goals = collection.weeklyGoals || this.workouts
      .filter((workout) => availableIds.has(workout.id))
      .map((workout) => ({
        label: workout.name,
        workoutIds: [workout.id],
        target: 1,
        launchWorkoutId: workout.id,
      }));
    return goals.map((goal) => {
      const workoutIds = goal.workoutIds.filter((id) => availableIds.has(id));
      return {
        ...goal,
        workoutIds,
        launchWorkoutId: workoutIds.includes(goal.launchWorkoutId)
          ? goal.launchWorkoutId : workoutIds[0],
      };
    }).filter((goal) => goal.workoutIds.length > 0);
  }

  getProgrammeWeek(collection, now = new Date(), offset = 0) {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - (start.getDay() + 6) % 7 + offset * 7);
    const end = new Date(start);
    end.setDate(end.getDate() + 7);
    const ids = new Set(collection.workoutIds);
    const finished = new Map();
    const started = new Map();
    const add = (map, entry) => {
      const date = new Date(entry.date);
      if (!ids.has(entry.workoutId) || !(date >= start && date < end && date <= now)) return;
      const key = this.getLocalDateKey(date);
      if (!map.has(entry.workoutId)) map.set(entry.workoutId, new Set());
      map.get(entry.workoutId).add(key);
    };
    this.workoutHistory.forEach((entry) => {
      if (entry.totalSets > 0 || entry.exercises?.some((exercise) => exercise.sets > 0)) {
        add(finished, entry);
      }
    });
    this.sessions.forEach((entry) => {
      if (entry.sets?.length > 0) add(started, entry);
    });
    const datesFor = (map, workoutIds) =>
      new Set(workoutIds.flatMap((id) => [...(map.get(id) || [])]));
    const goals = this.getProgrammeGoals(collection).map((goal) => {
      const completedDays = datesFor(finished, goal.workoutIds);
      const startedDays = datesFor(started, goal.workoutIds);
      completedDays.forEach((date) => startedDays.delete(date));
      return { ...goal, completedDays, startedDays };
    });
    const days = Array.from({ length: 7 }, (_, index) => {
      const date = new Date(start);
      date.setDate(date.getDate() + index);
      const key = this.getLocalDateKey(date);
      const done = [...finished.values()].filter((dates) => dates.has(key)).length;
      const inProgress = [...started.entries()].filter(([id, dates]) =>
        dates.has(key) && !finished.get(id)?.has(key)).length;
      return { date, key, done, inProgress };
    });
    const target = goals.reduce((sum, goal) => sum + goal.target, 0);
    const completed = goals.reduce((sum, goal) =>
      sum + Math.min(goal.target, goal.completedDays.size), 0);
    const workouts = this.workouts.filter((workout) => ids.has(workout.id))
      .map((workout) => ({
        name: workout.name,
        completedDays: datesFor(finished, [workout.id]),
        startedDays: new Set([...(started.get(workout.id) || [])]
          .filter((date) => !finished.get(workout.id)?.has(date))),
      }))
      .filter((workout) => workout.completedDays.size || workout.startedDays.size);
    return { start, end, goals, days, target, completed, workouts };
  }

  renderWeeklyProgramme() {
    const container = document.getElementById("weeklyProgramme");
    if (!container) return;
    const collection = this.collections.find((item) => item.id === this.weeklyCollectionId)
      || this.collections[0];
    container.classList.toggle("hidden", !collection);
    if (!collection) return;
    this.weeklyCollectionId = collection.id;
    const now = new Date();
    const week = this.getProgrammeWeek(collection, now, this.weeklyOffset);
    const currentWeek = this.weeklyOffset === 0;
    const settingsOpen = container.querySelector(".weekly-settings")?.open;
    const breakdownOpen = container.querySelector(".weekly-breakdown")?.open;
    const lastDay = week.days[6].date;
    const formatDate = (date) => date.toLocaleDateString(undefined, {
      month: "short", day: "numeric",
    });
    const daysLabel = (dates) => [...dates].sort().map((key) => {
      const day = week.days.find((item) => item.key === key);
      return day.date.toLocaleDateString(undefined, { weekday: "short" });
    }).join(", ");
    // Past days with sets but no Finish Workout. Today's is still under way.
    const unfinished = (goal) => [...goal.startedDays].sort()
      .filter((key) => key !== this.getLocalDateKey(now))
      .flatMap((key) => goal.workoutIds
        .filter((id) => this.getSessionsForDay(id, key).length > 0)
        .map((id) => ({ id, key })));
    const progress = week.target ? Math.round(week.completed / week.target * 100) : 0;
    container.innerHTML = `
      <div class="weekly-heading">
        <div>
          <p class="weekly-eyebrow">YOUR TRAINING RHYTHM</p>
          <h2 id="weeklyProgrammeTitle">${currentWeek ? "This week" : "Week in review"}</h2>
        </div>
        <div class="weekly-navigation">
          <button type="button" class="weekly-icon-btn" data-week-step="-1" aria-label="Previous week">&#8249;</button>
          <span>${this.escapeHtml(formatDate(week.start))} - ${this.escapeHtml(formatDate(lastDay))}</span>
          <button type="button" class="weekly-icon-btn" data-week-step="1" aria-label="Next week" ${currentWeek ? "disabled" : ""}>&#8250;</button>
        </div>
      </div>
      <label class="weekly-programme-picker">
        <span class="sr-only">Weekly programme</span>
        <select id="weeklyProgrammeSelect">${this.collections.map((item) =>
          `<option value="${item.id}" ${item.id === collection.id ? "selected" : ""}>${this.escapeHtml(item.name)}</option>`
        ).join("")}</select>
      </label>
      <div class="weekly-progress-copy" role="status">
        <strong>${week.completed}<span> / ${week.target} planned sessions</span></strong>
        <span>${week.target && week.completed === week.target ? "Weekly goals met" : "One session at a time"}</span>
      </div>
      <progress class="weekly-progress" value="${week.completed}" max="${week.target || 1}" aria-label="Weekly goal progress">${progress}%</progress>
      <ol class="weekly-days" aria-label="Monday to Sunday activity">
        ${week.days.map((day) => `
          <li class="${day.done ? "has-completed" : day.inProgress ? "has-started" : ""} ${day.key === this.getLocalDateKey(now) ? "is-today" : ""}">
            <span class="sr-only">${this.escapeHtml(formatDate(day.date))}${day.key === this.getLocalDateKey(now) ? ", today" : ""}: ${day.done} finished, ${day.inProgress} started. </span>
            <span aria-hidden="true">${day.date.toLocaleDateString(undefined, { weekday: "short" }).slice(0, 1)}</span>
            <span class="weekly-day-number" aria-hidden="true">${day.date.getDate()}</span>
          </li>`).join("")}
      </ol>
      <ul class="weekly-goals">
        ${week.goals.map((goal, index) => {
          const met = goal.target > 0 && goal.completedDays.size >= goal.target;
          const status = [
            goal.completedDays.size ? `Done ${daysLabel(goal.completedDays)}` : "Not finished yet",
            goal.startedDays.size ? `Started ${daysLabel(goal.startedDays)}` : "",
          ].filter(Boolean).join(" · ");
          return `
            <li class="weekly-goal ${met ? "is-met" : ""}">
              <span class="weekly-goal-check" aria-hidden="true">${met ? "&#10003;" : ""}</span>
              <div class="weekly-goal-content">
                <div class="weekly-goal-title"><h3>${this.escapeHtml(goal.label)}</h3><span>${goal.target ? `${goal.completedDays.size} / ${goal.target}` : `${goal.completedDays.size} days`}<span class="sr-only"> finished</span></span></div>
                <p>${this.escapeHtml(status)}</p>
                ${unfinished(goal).map(({ id, key }) => `
                  <button type="button" class="weekly-finish-btn" data-finish-workout="${id}" data-finish-day="${key}">Mark ${this.escapeHtml(daysLabel([key]))} as finished${goal.workoutIds.length > 1 ? `<span class="sr-only">: ${this.escapeHtml(this.workouts.find((item) => item.id === id).name)}</span>` : ""}</button>`).join("")}
                ${goal.workoutIds.length > 1 ? `
                  <label class="weekly-drill-picker"><span class="sr-only">Workout for ${this.escapeHtml(goal.label)}</span>
                    <select data-goal-workout="${index}">${goal.workoutIds.map((id) => {
                      const workout = this.workouts.find((item) => item.id === id);
                      return `<option value="${id}" ${id === goal.launchWorkoutId ? "selected" : ""}>${this.escapeHtml(workout.name)}</option>`;
                    }).join("")}</select>
                  </label>` : ""}
              </div>
              <button type="button" class="weekly-start-btn" data-start-goal="${index}" aria-label="Open ${this.escapeHtml(goal.label)}">&#8599;</button>
            </li>`;
        }).join("")}
      </ul>
      ${week.goals.length ? "" : '<p class="weekly-help">Add workouts to this collection in Manage to build your weekly checklist.</p>'}
      <p class="weekly-help">Counted once per workout day after <strong>Finish Workout</strong>. Short practice counts too; you don't need a full drill session each time.</p>
      ${week.workouts.length ? `
        <details class="weekly-breakdown" ${breakdownOpen ? "open" : ""}>
          <summary>Workout breakdown (${week.workouts.length})</summary>
          <ul>${week.workouts.map((workout) => `
            <li><strong>${this.escapeHtml(workout.name)}</strong>
              <span>${workout.completedDays.size} finished${workout.completedDays.size ? ` (${this.escapeHtml(daysLabel(workout.completedDays))})` : ""}${workout.startedDays.size ? ` · ${workout.startedDays.size} started (${this.escapeHtml(daysLabel(workout.startedDays))})` : ""}</span>
            </li>`).join("")}</ul>
        </details>` : ""}
      <details class="weekly-settings" ${settingsOpen ? "open" : ""}>
        <summary>Adjust weekly goals</summary>
        <p class="weekly-help">Targets repeat each week. Choose 0 to track without a target. Changes also apply when reviewing past weeks.</p>
        ${week.goals.map((goal, index) => `
          <label class="weekly-target-label"><span>${this.escapeHtml(goal.label)}</span><input type="number" min="0" max="7" step="1" required inputmode="numeric" value="${goal.target}" data-goal-target="${index}" aria-label="${this.escapeHtml(goal.label)} days per week" /></label>`).join("")}
      </details>
    `;
    container.querySelector("#weeklyProgrammeSelect").addEventListener("change", (event) => {
      this.weeklyCollectionId = Number(event.target.value);
      localStorage.setItem("weeklyCollectionId", String(this.weeklyCollectionId));
      this.renderWeeklyProgramme();
    });
    container.querySelectorAll("[data-week-step]").forEach((button) => {
      button.addEventListener("click", () => {
        this.weeklyOffset = Math.min(0, this.weeklyOffset + Number(button.dataset.weekStep));
        this.renderWeeklyProgramme();
      });
    });
    container.querySelectorAll("[data-finish-workout]").forEach((button) => {
      button.addEventListener("click", () =>
        this.finishPastWorkout(Number(button.dataset.finishWorkout), button.dataset.finishDay));
    });
    container.querySelectorAll("[data-start-goal]").forEach((button) => {
      button.addEventListener("click", () => {
        const goal = week.goals[Number(button.dataset.startGoal)];
        this.showExerciseList(this.workouts.find((workout) => workout.id === goal.launchWorkoutId));
      });
    });
    container.querySelectorAll("[data-goal-workout], [data-goal-target]").forEach((input) => {
      input.addEventListener("change", () => {
        if (!input.reportValidity()) return;
        const goals = this.getProgrammeGoals(collection);
        if (input.dataset.goalTarget !== undefined) {
          goals[Number(input.dataset.goalTarget)].target = Number(input.value);
        } else {
          goals[Number(input.dataset.goalWorkout)].launchWorkoutId = Number(input.value);
        }
        collection.weeklyGoals = goals;
        collection.updatedAt = new Date().toISOString();
        this.saveCollections();
        this.renderWeeklyProgramme();
      });
    });
  }

  renderWorkoutList() {
    this.renderWeeklyProgramme();
    const container = document.getElementById("workoutList");
    container.innerHTML = "";
    const activeFilters = this.workoutFilters;
    const favoritesOnly = this.favoriteFilterOnly;
    const searchTerm = this.workoutSearchTerm?.toLowerCase() || "";

    // Determine which workouts pass the active collection filter.
    let collectionWorkoutIds = null; // null = no collection filter
    if (this.activeCollectionId !== null) {
      const col = this.collections.find(
        (c) => c.id === this.activeCollectionId,
      );
      if (col) {
        collectionWorkoutIds = new Set(col.workoutIds);
      }
    }

    // Detect the "no muscle filter" state. Muscle-group chips are a subset
    // (e.g. "Serratus Anterior" and "Quads/Glutes" have no chip) so
    // activeFilters.size doesn't line up cleanly with musclesInApp. We use
    // the DOM: the "All" chip's `active` class means the user hasn't
    // narrowed the muscle filter.
    const allMuscleChip = document.querySelector(
      '#workoutFilters .muscle-filter-btn[data-muscle="all"]',
    );
    const muscleFilterInactive = allMuscleChip?.classList.contains("active");

    const passesMuscleFilter = (workout) => {
      if (muscleFilterInactive) return true;
      const workoutMuscles = workout.exercises.map((ex) => ex.muscle_group);
      return workoutMuscles.some((muscle) => activeFilters.has(muscle));
    };

    const passesTextFilter = (workout) => {
      if (!searchTerm) return true;
      return workout.name.toLowerCase().includes(searchTerm);
    };

    const passesFavoriteFilter = (workout) => {
      if (!favoritesOnly) return true;
      return workout.favorite;
    };

    const passesAll = (workout) =>
      (!collectionWorkoutIds || collectionWorkoutIds.has(workout.id)) &&
      passesMuscleFilter(workout) &&
      passesTextFilter(workout) &&
      passesFavoriteFilter(workout);

    // ---- Grouped mode: All chip selected, no other filters, and there ARE
    // collections. This is the default view and makes phases immediately
    // discoverable at a glance.
    const groupedMode =
      this.activeCollectionId === null &&
      muscleFilterInactive &&
      !searchTerm &&
      !favoritesOnly &&
      this.collections.length > 0;

    if (groupedMode) {
      this.renderGroupedWorkoutList(container);
      return;
    }

    // ---- Flat mode (a collection or filter is active).
    const sortedWorkouts = [
      ...this.workouts.filter((w) => w.favorite),
      ...this.workouts.filter((w) => !w.favorite),
    ].filter(passesAll);

    // Preserve collection order when a specific collection is active.
    if (collectionWorkoutIds && this.activeCollectionId !== null) {
      const col = this.collections.find(
        (c) => c.id === this.activeCollectionId,
      );
      if (col) {
        const order = new Map(col.workoutIds.map((id, i) => [id, i]));
        sortedWorkouts.sort(
          (a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0),
        );
      }
    }

    if (sortedWorkouts.length === 0) {
      const empty = document.createElement("div");
      empty.className = "workout-empty-state";
      if (this.activeCollectionId !== null) {
        const col = this.collections.find(
          (c) => c.id === this.activeCollectionId,
        );
        empty.innerHTML = `
          <p class="workout-empty-title">No workouts in "${
            col ? this.escapeHtml(col.name) : "this collection"
          }" match the current filters.</p>
          <p class="workout-empty-body">Clear the search, muscle filters, or pick a different collection.</p>`;
      } else {
        empty.innerHTML = `
          <p class="workout-empty-title">No workouts match the current filters.</p>
          <p class="workout-empty-body">Clear a filter or add a new workout in the Manage tab.</p>`;
      }
      container.appendChild(empty);
      return;
    }

    // Header for the flat list (context lets user know what they're viewing).
    if (this.activeCollectionId !== null) {
      const col = this.collections.find(
        (c) => c.id === this.activeCollectionId,
      );
      if (col) {
        container.appendChild(
          this.createCollectionSectionHeader(col, sortedWorkouts.length),
        );
      }
    }

    const grid = document.createElement("div");
    grid.className = "workout-grid workout-grid-flat";
    sortedWorkouts.forEach((workout, i) => {
      const card = this.createWorkoutCard(workout);
      card.style.setProperty("--stagger-index", String(Math.min(i, 8)));
      grid.appendChild(card);
    });
    container.appendChild(grid);
  }

  renderGroupedWorkoutList(container) {
    // Introductory line the very first time the user lands here.
    const intro = document.createElement("p");
    intro.className = "workout-list-intro";
    intro.textContent =
      "Pick a training phase, then a workout. Tap a chip above to filter to a single phase.";
    container.appendChild(intro);

    // Sort collections in their defined order.
    const orderedCollections = [...this.collections];

    // Track which workouts land in at least one collection.
    const assignedWorkoutIds = new Set();
    orderedCollections.forEach((col) =>
      col.workoutIds.forEach((id) => assignedWorkoutIds.add(id)),
    );

    let staggerCursor = 0;
    orderedCollections.forEach((col) => {
      const workouts = col.workoutIds
        .map((id) => this.workouts.find((w) => w.id === id))
        .filter(Boolean);
      if (workouts.length === 0) return;

      const header = this.createCollectionSectionHeader(col, workouts.length);
      header.style.setProperty("--stagger-index", String(Math.min(staggerCursor, 8)));
      container.appendChild(header);
      staggerCursor += 1;

      const grid = document.createElement("div");
      grid.className = "workout-grid workout-grid-grouped";
      workouts.forEach((workout) => {
        const card = this.createWorkoutCard(workout, {
          showCollectionBadges: false,
        });
        card.style.setProperty(
          "--stagger-index",
          String(Math.min(staggerCursor, 8)),
        );
        grid.appendChild(card);
        staggerCursor += 1;
      });
      container.appendChild(grid);
    });

    // Uncategorized workouts fall into an "Other workouts" section.
    const orphaned = this.workouts.filter((w) => !assignedWorkoutIds.has(w.id));
    if (orphaned.length > 0) {
      const header = document.createElement("div");
      header.className = "collection-section-header collection-section-header-other";
      header.innerHTML = `
        <div class="collection-section-heading">
          <span class="collection-section-dot" style="--collection-color: var(--text-muted)"></span>
          <h3 class="collection-section-title">Other workouts</h3>
          <span class="collection-section-count">${orphaned.length}</span>
        </div>
        <p class="collection-section-description">Not assigned to a training phase. Manage in Settings > Manage > Workouts > Collections.</p>
      `;
      container.appendChild(header);

      const grid = document.createElement("div");
      grid.className = "workout-grid workout-grid-grouped";
      // Favourites first within Other, then A-Z.
      orphaned
        .sort((a, b) => {
          if (!!b.favorite !== !!a.favorite) return b.favorite ? 1 : -1;
          return a.name.localeCompare(b.name);
        })
        .forEach((workout, i) => {
          const card = this.createWorkoutCard(workout);
          card.style.setProperty(
            "--stagger-index",
            String(Math.min(i, 8)),
          );
          grid.appendChild(card);
        });
      container.appendChild(grid);
    }
  }

  createCollectionSectionHeader(collection, count) {
    const header = document.createElement("div");
    header.className = "collection-section-header";
    header.style.setProperty("--collection-color", collection.color);
    const desc = collection.description
      ? `<p class="collection-section-description">${this.escapeHtml(collection.description)}</p>`
      : "";
    header.innerHTML = `
      <div class="collection-section-heading">
        <span class="collection-section-dot" aria-hidden="true"></span>
        <h3 class="collection-section-title">${this.escapeHtml(collection.name)}</h3>
        <span class="collection-section-count">${count}</span>
      </div>
      ${desc}
    `;
    return header;
  }

  escapeHtml(text) {
    const div = document.createElement("div");
    div.textContent = text ?? "";
    return div.innerHTML;
  }

  createWorkoutCard(workout, options = {}) {
    const { showCollectionBadges = true } = options;
    const card = document.createElement("div");
    card.className = "workout-card";
    card.setAttribute("tabindex", "0");
    card.setAttribute("role", "button");

    const header = document.createElement("div");
    header.className = "workout-card-header";

    const title = document.createElement("h3");
    title.className = "workout-card-title";
    title.textContent = workout.name;

    const favoriteToggle = document.createElement("button");
    favoriteToggle.className = `favorite-toggle ${
      workout.favorite ? "active" : ""
    }`;
    favoriteToggle.setAttribute("aria-pressed", workout.favorite);
    favoriteToggle.setAttribute(
      "aria-label",
      workout.favorite ? "Remove from favorites" : "Add to favorites",
    );
    favoriteToggle.innerHTML = `
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 17.27L18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z" />
      </svg>
    `;
    favoriteToggle.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggleFavorite(workout);
    });

    header.appendChild(title);
    header.appendChild(favoriteToggle);
    card.appendChild(header);

    const meta = document.createElement("div");
    meta.className = "workout-card-meta";
    const completion = this.getWorkoutCompletion(workout);
    meta.textContent = `${workout.exercises.length} exercises`;

    if (completion.allCompleted) {
      card.classList.add("workout-completed-today");
      const badge = document.createElement("span");
      badge.className = "pill pill-success workout-completion-badge";
      badge.textContent = "All done today";
      meta.appendChild(badge);
    }

    card.appendChild(meta);

    const muscleBadges = document.createElement("div");
    muscleBadges.className = "workout-muscle-badges";

    this.getWorkoutMuscleGroups(workout).forEach((muscle) => {
      const badge = document.createElement("span");
      badge.className = "workout-muscle-badge";
      badge.textContent = muscle;
      muscleBadges.appendChild(badge);
    });

    if (muscleBadges.childElementCount > 0) {
      card.appendChild(muscleBadges);
    }

    // Collection membership badges (colored pills matching the sidebar).
    // Skip when the card is already grouped visually under a collection header.
    if (showCollectionBadges) {
      const workoutCollections = this.getCollectionsForWorkout(workout.id);
      if (workoutCollections.length > 0) {
        const collectionRow = document.createElement("div");
        collectionRow.className = "workout-collection-badges";
        workoutCollections.forEach((col) => {
          const badge = document.createElement("span");
          badge.className = "workout-collection-badge";
          badge.style.setProperty("--collection-color", col.color);
          badge.textContent = col.name;
          collectionRow.appendChild(badge);
        });
        card.appendChild(collectionRow);
      }
    }

    const actions = document.createElement("div");
    actions.className = "workout-card-actions";

    const editBtn = document.createElement("button");
    editBtn.className = "btn-secondary btn-ghost";
    editBtn.type = "button";
    editBtn.textContent = "Edit";
    editBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.editWorkout(workout.id);
    });

    const duplicateBtn = document.createElement("button");
    duplicateBtn.className = "btn-secondary btn-ghost";
    duplicateBtn.type = "button";
    duplicateBtn.textContent = "Duplicate";
    duplicateBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.duplicateWorkout(workout);
    });

    actions.appendChild(editBtn);
    actions.appendChild(duplicateBtn);
    card.appendChild(actions);

    card.addEventListener("click", () => this.showExerciseList(workout));
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        this.showExerciseList(workout);
      }
    });

    return card;
  }

  getWorkoutMuscleGroups(workout) {
    const muscles = new Set();

    workout.exercises.forEach((exercise) => {
      if (!exercise.muscle_group) return;

      const parts = exercise.muscle_group
        .split(/[·,/&]+/)
        .map((part) => part.trim())
        .filter(Boolean);

      if (parts.length === 0) {
        muscles.add(exercise.muscle_group.trim());
        return;
      }

      parts.forEach((part) => muscles.add(part));
    });

    return Array.from(muscles).sort((a, b) => a.localeCompare(b));
  }

  toggleFavorite(workout) {
    workout.favorite = !workout.favorite;
    this.saveWorkouts();
    this.renderWorkoutList();
    this.showSuccessMessage(
      workout.favorite
        ? "Added to favorites for quick launch"
        : "Removed from favorites",
    );
  }

  duplicateWorkout(workout) {
    const copy = JSON.parse(JSON.stringify(workout));
    copy.id = Date.now();
    copy.name = `${workout.name} (Template)`;
    copy.favorite = false;
    this.workouts.push(copy);
    this.saveWorkouts();
    this.renderWorkoutList();
    this.renderWorkoutManager();
    this.renderCollectionsManager();
    this.renderCollectionFilterBar();
    this.showSuccessMessage("Workout duplicated. Edit to customize.");
  }

  // ============================================
  // Exercise List View
  // ============================================

  togglePairMode() {
    this.pairMode = !this.pairMode;
    this.selectedExercises = [];

    const toggleBtn = document.getElementById("pairModeToggle");
    const toggleText = document.getElementById("pairModeText");
    const notice = document.getElementById("pairModeNotice");

    if (this.pairMode) {
      toggleBtn.classList.add("btn-primary");
      toggleBtn.classList.remove("btn-secondary");
      toggleText.textContent = "Cancel Pairing";
      notice.classList.remove("hidden");
    } else {
      toggleBtn.classList.remove("btn-primary");
      toggleBtn.classList.add("btn-secondary");
      toggleText.textContent = "Pair Exercises";
      notice.classList.add("hidden");
    }

    this.renderExerciseList();
  }

  handleExerciseSelection(exercise, checkbox) {
    if (checkbox.checked) {
      this.selectedExercises.push(exercise);
    } else {
      this.selectedExercises = this.selectedExercises.filter(
        (e) => e.name !== exercise.name,
      );
    }

    const noticeText = document.getElementById("pairModeNoticeText");

    if (this.selectedExercises.length === 0) {
      noticeText.textContent = "Select 2 exercises to pair";
    } else if (this.selectedExercises.length === 1) {
      noticeText.textContent = `Selected: ${this.selectedExercises[0].name} - Select 1 more`;
    } else if (this.selectedExercises.length === 2) {
      noticeText.textContent = "Opening paired view...";
      // Show paired view
      setTimeout(() => {
        this.showPairedExerciseDetail(
          this.selectedExercises[0],
          this.selectedExercises[1],
        );
      }, 300);
    }

    // Disable other checkboxes if 2 are selected
    if (this.selectedExercises.length === 2) {
      document.querySelectorAll(".exercise-item-checkbox").forEach((cb) => {
        if (!cb.checked) {
          cb.disabled = true;
        }
      });
    }
  }

  isExerciseCompletedToday(exercise, workoutId) {
    return this.sessions.some(
      (session) =>
        session.exerciseName === exercise.name &&
        session.workoutId === workoutId &&
        this.isToday(session.date),
    );
  }

  getWorkoutCompletion(workout) {
    const exercises =
      this.currentSession && this.currentWorkout?.id === workout.id
        ? this.getActiveSessionExercises()
        : workout.exercises || [];
    const total = exercises.length;
    const completed = exercises.filter((exercise) =>
      this.isExerciseCompletedToday(exercise, workout.id),
    ).length;

    return {
      total,
      completed,
      allCompleted: total > 0 && completed === total,
    };
  }

  showExerciseList(workout) {
    this.currentWorkout = workout;
    this.setCurrentSessionForWorkout(workout);
    this.pairMode = false;
    this.selectedExercises = [];
    this.hideSessionAddPanel();

    // Reset pair mode UI
    const toggleBtn = document.getElementById("pairModeToggle");
    const toggleText = document.getElementById("pairModeText");
    const notice = document.getElementById("pairModeNotice");

    toggleBtn.classList.remove("btn-primary");
    toggleBtn.classList.add("btn-secondary");
    toggleText.textContent = "Pair Exercises";
    notice.classList.add("hidden");

    const workoutNameElement = document.getElementById("currentWorkoutName");
    workoutNameElement.textContent = workout.name;
    workoutNameElement.dataset.workoutId = workout.id;

    this.renderWorkoutNotes(workout);

    this.renderWorkoutInsights(workout);
    this.renderActivityOverview();

    this.updateSessionChecklist(workout);
    this.renderExerciseList();
    this.showView("exerciseListView");

    // Smart scroll: Find first incomplete exercise or scroll to top
    this.scrollToNextExercise(workout);
  }

  renderWorkoutNotes(workout) {
    const display = document.getElementById("workoutNotesDisplay");
    const content = document.getElementById("workoutNotesContent");
    const toggle = document.getElementById("workoutNotesToggle");
    if (!display || !content) return;

    if (!workout.notes) {
      display.style.display = "none";
      return;
    }
    content.textContent = workout.notes;
    display.style.display = "block";
    if (toggle) {
      toggle.setAttribute("aria-expanded", "false");
      toggle.textContent = "Show more";
    }
    this.updateWorkoutNotesToggle();
  }

  // Long notes are clamped on phones (see .workout-notes.is-collapsed) so the
  // exercise list stays on the first screen. Needs the view to be visible.
  updateWorkoutNotesToggle() {
    const display = document.getElementById("workoutNotesDisplay");
    const content = document.getElementById("workoutNotesContent");
    const toggle = document.getElementById("workoutNotesToggle");
    if (!display || !content || !toggle) return;
    if (display.style.display === "none") return;
    if (toggle.getAttribute("aria-expanded") === "true") return;

    display.classList.add("is-collapsed");
    const clipped = content.scrollHeight > content.clientHeight + 1;
    toggle.classList.toggle("hidden", !clipped);
    if (!clipped) display.classList.remove("is-collapsed");
  }

  toggleWorkoutNotes() {
    const display = document.getElementById("workoutNotesDisplay");
    const toggle = document.getElementById("workoutNotesToggle");
    const expanded = toggle.getAttribute("aria-expanded") !== "true";
    display.classList.toggle("is-collapsed", !expanded);
    toggle.setAttribute("aria-expanded", String(expanded));
    toggle.textContent = expanded ? "Show less" : "Show more";
  }

  getActiveSessionExercises() {
    if (this.currentSession?.exercises) return this.currentSession.exercises;
    return this.currentWorkout?.exercises || [];
  }

  createSessionFromWorkout(workout) {
    return {
      workoutId: workout.id,
      workoutName: workout.name,
      exercises: (workout.exercises || []).map((exercise) => ({ ...exercise })),
      // Only set to true when the user actively edits this session's
      // exercise list (add / remove / reorder). Until then, we always
      // rebuild from the workout template so edits made elsewhere (Manage
      // panel, Google Drive sync from another device) surface here.
      userModifiedExercises: false,
    };
  }

  setCurrentSessionForWorkout(workout) {
    const persisted = this.activeSessionDrafts?.[workout.id];
    const templateExercises = (workout.exercises || []).map((exercise) => ({
      ...exercise,
    }));

    // If the user has actively edited this session's exercise list (via the
    // red X or the "Add exercise" panel), preserve their edits verbatim.
    // Otherwise always take the current workout template — this keeps the
    // exercise-list screen in sync with edits made in the Manage panel or
    // pulled in from another device via Google Drive.
    if (persisted?.exercises?.length && persisted.userModifiedExercises) {
      this.currentSession = {
        ...persisted,
        workoutId: workout.id,
        workoutName: workout.name,
        exercises: (persisted.exercises || []).map((exercise) => ({
          ...exercise,
        })),
        userModifiedExercises: true,
      };
    } else {
      this.currentSession = {
        ...(persisted || {}),
        workoutId: workout.id,
        workoutName: workout.name,
        exercises: templateExercises,
        userModifiedExercises: false,
      };
    }

    this.persistCurrentSession();
  }

  markSessionUserModified() {
    if (!this.currentSession) return;
    this.currentSession.userModifiedExercises = true;
  }

  persistCurrentSession() {
    if (!this.currentSession?.workoutId) return;

    this.activeSessionDrafts[this.currentSession.workoutId] = {
      ...this.currentSession,
      workoutName: this.currentWorkout?.name || this.currentSession.workoutName,
      exercises: (this.currentSession.exercises || []).map((exercise) => ({
        ...exercise,
      })),
      userModifiedExercises: !!this.currentSession.userModifiedExercises,
      updatedAt: new Date().toISOString(),
    };

    this.saveActiveSessionDrafts();
  }

  clearPersistedSession(workoutId) {
    if (!this.activeSessionDrafts?.[workoutId]) return;
    delete this.activeSessionDrafts[workoutId];
    this.saveActiveSessionDrafts();
  }

  scrollToNextExercise(workout) {
    // Find the first incomplete exercise
    const exercises = this.getActiveSessionExercises() || workout.exercises;
    let firstIncompleteIndex = -1;

    for (let i = 0; i < exercises.length; i++) {
      if (!this.isExerciseCompletedToday(exercises[i], workout.id)) {
        firstIncompleteIndex = i;
        break;
      }
    }

    // If no exercises completed yet, scroll to top
    if (firstIncompleteIndex === 0) {
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }

    // If some exercises are completed, scroll to the first incomplete one
    if (firstIncompleteIndex > 0) {
      // Wait for DOM to render
      setTimeout(() => {
        const exerciseItems = document.querySelectorAll(".exercise-item");
        if (exerciseItems[firstIncompleteIndex]) {
          const item = exerciseItems[firstIncompleteIndex];
          const headerHeight =
            document.querySelector(".app-header")?.offsetHeight || 100;
          const itemTop = item.getBoundingClientRect().top + window.scrollY;

          // Scroll so the item is visible with some padding, ensuring 3rd item is in view
          // Add extra offset to show the item below it clearly
          const offset = headerHeight + 20;
          window.scrollTo({
            top: Math.max(0, itemTop - offset),
            behavior: "smooth",
          });
        }
      }, 100);
    } else {
      // All exercises completed, scroll to top
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  updateSessionChecklist(workout) {
    const checklist = document.getElementById("sessionChecklist");
    if (!checklist) return;

    const { total, completed } = this.getWorkoutCompletion(workout);
    checklist.innerHTML = `
      <span>${completed}/${total} done today</span>
      <div class="session-progress-bar"><div class="session-progress-fill" style="width: ${
        total === 0 ? 0 : Math.round((completed / total) * 100)
      }%"></div></div>
    `;
  }

  renderExerciseList() {
    const container = document.getElementById("exerciseList");
    container.innerHTML = "";

    this.getActiveSessionExercises().forEach((exercise, index) => {
      const item = this.createExerciseItem(exercise, index);
      container.appendChild(item);
    });
  }

  createExerciseItem(exercise, index) {
    const item = document.createElement("div");
    item.className = "exercise-item";
    item.dataset.index = index;

    if (this.pairMode) {
      item.classList.add("pair-mode");

      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "exercise-item-checkbox";
      checkbox.addEventListener("change", (e) => {
        e.stopPropagation();
        this.handleExerciseSelection(exercise, checkbox);
        item.classList.toggle("selected", checkbox.checked);
      });
      item.appendChild(checkbox);
    } else {
      item.setAttribute("tabindex", "0");
      item.setAttribute("role", "button");
    }

    const content = document.createElement("div");
    content.className = "exercise-item-content";

    const details = document.createElement("div");
    details.className = "exercise-item-details";

    const name = document.createElement("div");
    name.className = "exercise-item-name";
    name.textContent = exercise.name;

    const meta = document.createElement("div");
    meta.className = "exercise-item-meta";

    const lastSession = this.getLastSession(exercise.name);
    if (lastSession) {
      const date = new Date(lastSession.date);
      const setCount = lastSession.sets.length;
      meta.textContent = `Last: ${this.formatDayDate(date)} • ${setCount} set${
        setCount === 1 ? "" : "s"
      }`;
    }

    details.appendChild(name);
    details.appendChild(meta);

    // Add muscle group badges
    if (exercise.muscle_group) {
      const muscleBadges = document.createElement("div");
      muscleBadges.className = "exercise-muscle-badges";

      // Split muscle groups if there are multiple (comma-separated)
      const muscleGroups = exercise.muscle_group
        .split(",")
        .map((m) => m.trim());
      muscleGroups.forEach((muscle) => {
        const badge = document.createElement("span");
        badge.className = "exercise-muscle-badge";
        badge.textContent = muscle;
        muscleBadges.appendChild(badge);
      });

      details.appendChild(muscleBadges);
    }
    content.appendChild(details);

    const status = document.createElement("div");
    status.className = "exercise-item-status";
    const completedToday = this.isExerciseCompletedToday(
      exercise,
      this.currentWorkout.id,
    );

    if (completedToday) {
      item.classList.add("exercise-completed-today");
      const badge = document.createElement("span");
      badge.className = "pill pill-success";
      badge.textContent = "Completed today";
      status.appendChild(badge);
      content.appendChild(status);
    }

    const reorderControls = document.createElement("div");
    reorderControls.className = "exercise-reorder-controls";

    const moveUpBtn = document.createElement("button");
    moveUpBtn.className = "btn-icon reorder-btn";
    moveUpBtn.type = "button";
    moveUpBtn.setAttribute("aria-label", `Move ${exercise.name} up`);
    moveUpBtn.innerHTML = `
      <svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path stroke-linecap="round" stroke-linejoin="round" d="M12 4l-6 6m6-6l6 6m-6-6v16" />
      </svg>
    `;
    moveUpBtn.disabled = index === 0;
    moveUpBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.moveExercise(index, -1);
    });

    const moveDownBtn = document.createElement("button");
    moveDownBtn.className = "btn-icon reorder-btn";
    moveDownBtn.type = "button";
    moveDownBtn.setAttribute("aria-label", `Move ${exercise.name} down`);
    moveDownBtn.innerHTML = `
      <svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path stroke-linecap="round" stroke-linejoin="round" d="M12 20l6-6m-6 6l-6-6m6 6V4" />
      </svg>
    `;
    moveDownBtn.disabled =
      index === (this.getActiveSessionExercises().length || 0) - 1;
    moveDownBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.moveExercise(index, 1);
    });

    reorderControls.appendChild(moveUpBtn);
    reorderControls.appendChild(moveDownBtn);

    if (this.currentSession) {
      const removeBtn = document.createElement("button");
      removeBtn.className = "btn-icon reorder-btn danger";
      removeBtn.type = "button";
      removeBtn.setAttribute(
        "aria-label",
        `Remove ${exercise.name} from this session`,
      );
      removeBtn.innerHTML = `
        <svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
        </svg>
      `;
      removeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.removeExerciseFromSession(index);
      });
      reorderControls.appendChild(removeBtn);
    }

    const chevron = document.createElement("div");
    chevron.className = "exercise-item-chevron";
    chevron.innerHTML = `
            <svg class="icon icon-md" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/>
            </svg>
        `;

    item.appendChild(content);
    item.appendChild(reorderControls);
    if (!this.pairMode) {
      item.appendChild(chevron);
    }

    if (!this.pairMode) {
      item.addEventListener("click", () => this.showExerciseDetail(exercise));
      item.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          this.showExerciseDetail(exercise);
        }
      });
    }

    return item;
  }

  reorderExercises(fromIndex, toIndex) {
    const exercises = this.getActiveSessionExercises();
    if (!Array.isArray(exercises)) return;
    if (toIndex < 0 || toIndex >= exercises.length) return;

    const [moved] = exercises.splice(fromIndex, 1);
    exercises.splice(toIndex, 0, moved);
    if (!this.currentSession) {
      this.saveWorkouts();
    } else {
      // Session-level reorder counts as a user modification, so the draft
      // wins next time this workout is opened.
      this.markSessionUserModified();
    }
    this.renderExerciseList();

    if (this.currentSession) {
      this.persistCurrentSession();
    }

    // Highlight the moved exercise at its new position
    this.highlightExerciseAtIndex(toIndex);
  }

  moveExercise(index, direction) {
    const newIndex = index + direction;
    const exercises = this.getActiveSessionExercises();
    if (!exercises.length) return;
    if (newIndex < 0 || newIndex >= exercises.length) return;
    this.reorderExercises(index, newIndex);
  }

  removeExerciseFromSession(index) {
    if (!this.currentSession?.exercises) return;
    const removed = this.currentSession.exercises.splice(index, 1);
    this.markSessionUserModified();
    this.renderExerciseList();
    this.updateSessionChecklist(this.currentWorkout);
    this.persistCurrentSession();
    if (removed[0]) {
      this.showSuccessMessage(
        `${removed[0].name} removed from this session only`,
      );
    }
  }

  showSessionAddPanel() {
    const panel = document.getElementById("sessionAddPanel");
    if (!panel) return;
    panel.classList.remove("hidden");
    const search = document.getElementById("sessionAddSearch");
    if (search) {
      search.value = "";
      setTimeout(() => search.focus(), 50);
    }
    this.renderSessionAddList();
  }

  hideSessionAddPanel() {
    const panel = document.getElementById("sessionAddPanel");
    if (!panel) return;
    panel.classList.add("hidden");
  }

  renderSessionAddList() {
    const list = document.getElementById("sessionAddList");
    if (!list) return;

    const searchTerm = document
      .getElementById("sessionAddSearch")
      ?.value.toLowerCase()
      .trim();

    const existingNames = new Set(
      this.getActiveSessionExercises().map((ex) => ex.name),
    );

    let available = this.exerciseLibrary.filter(
      (exercise) => !existingNames.has(exercise.name),
    );

    if (searchTerm) {
      available = available.filter(
        (exercise) =>
          exercise.name.toLowerCase().includes(searchTerm) ||
          (exercise.muscle_group || "").toLowerCase().includes(searchTerm),
      );
    }

    list.innerHTML = "";

    if (available.length === 0) {
      list.innerHTML =
        '<p class="text-muted">No exercises found. Try a different search.</p>';
      return;
    }

    available.slice(0, 25).forEach((exercise) => {
      const item = document.createElement("div");
      item.className = "session-add-item";

      const meta = document.createElement("div");
      meta.className = "session-add-meta";

      const name = document.createElement("div");
      name.className = "session-add-name";
      name.textContent = exercise.name;

      const muscle = document.createElement("div");
      muscle.className = "session-add-muscle";
      muscle.textContent = exercise.muscle_group;

      meta.appendChild(name);
      meta.appendChild(muscle);

      const addBtn = document.createElement("button");
      addBtn.type = "button";
      addBtn.className = "btn-secondary btn-sm";
      addBtn.textContent = "Add to session";
      addBtn.addEventListener("click", () => {
        this.addExerciseToSession(exercise);
      });

      item.appendChild(meta);
      item.appendChild(addBtn);
      list.appendChild(item);
    });
  }

  addExerciseToSession(exercise) {
    if (!this.currentSession?.exercises) return;
    if (
      this.currentSession.exercises.some(
        (existing) => existing.name === exercise.name,
      )
    ) {
      this.showSuccessMessage("Already in this session");
      return;
    }

    this.currentSession.exercises.push({ ...exercise });
    this.markSessionUserModified();
    this.renderExerciseList();
    this.updateSessionChecklist(this.currentWorkout);
    this.persistCurrentSession();
    this.showSuccessMessage(`${exercise.name} added to this session`);
  }

  highlightExerciseAtIndex(index) {
    // Wait for DOM to update, then highlight the exercise
    setTimeout(() => {
      const exerciseList = document.getElementById("exerciseList");
      if (!exerciseList) return;

      // Remove any existing highlights
      exerciseList
        .querySelectorAll(".exercise-item-highlight")
        .forEach((item) => {
          item.classList.remove("exercise-item-highlight");
        });

      const exerciseItem = exerciseList.children[index];
      if (!exerciseItem) return;

      // Add highlight class (stays until next action)
      exerciseItem.classList.add("exercise-item-highlight");

      // Scroll the item into view smoothly
      exerciseItem.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }, 50);
  }

  // ============================================
  // Exercise Detail View
  // ============================================

  showExerciseDetail(exercise) {
    this.currentExercise = exercise;
    this.pairedExercises = null;
    this.warmupAdded = false;

    // Clear any exercise highlights
    const exerciseList = document.getElementById("exerciseList");
    if (exerciseList) {
      exerciseList
        .querySelectorAll(".exercise-item-highlight")
        .forEach((item) => {
          item.classList.remove("exercise-item-highlight");
        });
    }

    document.getElementById("exerciseDetailName").textContent = exercise.name;
    document.getElementById("exerciseDetailMuscleGroup").textContent =
      exercise.muscle_group;

    // Display form info if it exists
    const formInfoCard = document.getElementById("exerciseFormInfo");
    const formNotesDisplay = document.getElementById(
      "exerciseFormNotesDisplay",
    );
    const formVideoDisplay = document.getElementById(
      "exerciseFormVideoDisplay",
    );

    if (exercise.form_notes || exercise.form_video) {
      formInfoCard.style.display = "block";

      // Display form notes
      if (exercise.form_notes) {
        const noteP = document.createElement("p");
        noteP.style.cssText =
          "margin-bottom: var(--spacing-md); color: var(--dark-text-primary); line-height: 1.6;";
        noteP.textContent = exercise.form_notes;
        formNotesDisplay.innerHTML = "";
        formNotesDisplay.appendChild(noteP);
      } else {
        formNotesDisplay.innerHTML = "";
      }

      // Display form video link
      if (exercise.form_video && /^https?:\/\//i.test(exercise.form_video)) {
        formVideoDisplay.innerHTML = "";
        const link = document.createElement("a");
        link.href = exercise.form_video;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.className = "btn-secondary";
        link.style.cssText =
          "display: inline-flex; align-items: center; gap: var(--spacing-xs);";
        link.innerHTML = `
            <svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path stroke-linecap="round" stroke-linejoin="round" d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z" />
              <path stroke-linecap="round" stroke-linejoin="round" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            Watch Form Video
        `;
        formVideoDisplay.appendChild(link);
      } else {
        formVideoDisplay.innerHTML = "";
      }
    } else {
      formInfoCard.style.display = "none";
    }

    // Show single exercise view, hide paired view
    document.getElementById("singleExerciseView").classList.remove("hidden");
    document.getElementById("pairedExerciseView").classList.add("hidden");

    const summary = document.getElementById("sessionSummary");
    summary.classList.add("hidden");
    summary.innerHTML = "";

    this.renderPreviousSession(exercise);
    this.renderSessionForm(exercise);
    this.renderRirField("rirField", exercise);
    this.renderSessionHistory(exercise);
    this.renderExerciseInsights(exercise);

    this.showView("exerciseDetailView");

    // Update header context title after view is shown
    this.updateHeaderContextTitle();
  }

  showPairedExerciseDetail(exercise1, exercise2) {
    this.pairedExercises = [exercise1, exercise2];
    this.pairMode = false;
    this.selectedExercises = [];

    document.getElementById("exerciseDetailName").textContent =
      `${exercise1.name} + ${exercise2.name}`;
    document.getElementById("exerciseDetailMuscleGroup").textContent =
      "Paired Exercises";

    // Hide single exercise view, show paired view
    document.getElementById("singleExerciseView").classList.add("hidden");
    document.getElementById("pairedExerciseView").classList.remove("hidden");

    // Set up exercise 1
    document.getElementById("pairedExercise1Name").textContent = exercise1.name;
    document.getElementById("pairedExercise1MuscleGroup").textContent =
      exercise1.muscle_group;
    this.renderPairedPreviousSession(exercise1, "pairedPreviousSession1");
    this.renderPairedSessionForm(exercise1, "pairedSetsContainer1", 1);
    this.renderRirField("pairedRirField1", exercise1);

    // Set up exercise 2
    document.getElementById("pairedExercise2Name").textContent = exercise2.name;
    document.getElementById("pairedExercise2MuscleGroup").textContent =
      exercise2.muscle_group;
    this.renderPairedPreviousSession(exercise2, "pairedPreviousSession2");
    this.renderPairedSessionForm(exercise2, "pairedSetsContainer2", 2);
    this.renderRirField("pairedRirField2", exercise2);

    this.showView("exerciseDetailView");

    // Update header context title for paired exercises
    const headerContextRow =
      document.getElementById("headerContextTitle")?.parentElement;
    const headerContextTitle = document.getElementById("headerContextTitle");
    const headerContextBadges = document.getElementById("headerContextBadges");

    if (headerContextTitle && headerContextRow && headerContextBadges) {
      headerContextTitle.textContent = `${exercise1.name} + ${exercise2.name}`;

      // Add both muscle badges
      headerContextBadges.innerHTML = `
        <span class="muscle-badge">${exercise1.muscle_group}</span>
        <span class="muscle-badge">${exercise2.muscle_group}</span>
      `;

      headerContextRow.style.display = "flex";
    }

    this.autoResizeExerciseTitles();
    this.updateLayoutOffsets();
  }

  renderPairedPreviousSession(exercise, containerId) {
    const container = document.getElementById(containerId);
    const lastSession = this.getLastSession(exercise.name);

    if (!lastSession) {
      container.innerHTML =
        '<p class="previous-session-empty">No previous session</p>';
      return;
    }

    const sessionDiv = document.createElement("div");

    lastSession.sets.forEach((set, index) => {
      const setDiv = document.createElement("div");
      setDiv.className = "previous-set";

      const label = document.createElement("span");
      label.className = "previous-set-label";
      label.textContent = `Set ${index + 1}`;

      const values = document.createElement("span");
      values.className = "previous-set-values";
      values.textContent = this.formatSet(set);

      setDiv.appendChild(label);
      setDiv.appendChild(values);
      sessionDiv.appendChild(setDiv);
    });

    const meta = document.createElement("div");
    meta.className = "session-meta";
    const date = new Date(lastSession.date);
    meta.textContent = `${this.formatDate(date)}`;
    sessionDiv.appendChild(meta);

    container.innerHTML = "";
    container.appendChild(sessionDiv);
  }

  renderPairedSessionForm(exercise, containerId, exerciseNum) {
    const container = document.getElementById(containerId);
    container.innerHTML = "";

    const lastSession = this.getLastSession(exercise.name);
    const defaultSets = lastSession
      ? lastSession.sets.length
      : exercise.sets || 3;

    for (let i = 0; i < defaultSets; i++) {
      let defaultReps = exercise.reps;
      let defaultWeight = exercise.weight_kg;

      if (lastSession && lastSession.sets[i]) {
        defaultReps = lastSession.sets[i].reps;
        defaultWeight = lastSession.sets[i].weight_kg;
      }

      this.addPairedSetRow(exerciseNum, i + 1, defaultReps, defaultWeight);
    }
  }

  addPairedSetRow(
    exerciseNum,
    setNumber = null,
    defaultReps = "",
    defaultWeight = "",
  ) {
    const containerId = `pairedSetsContainer${exerciseNum}`;
    const container = document.getElementById(containerId);
    const currentSetCount = container.children.length;
    const setNum = setNumber || currentSetCount + 1;

    const nearestPreviousRow = container.lastElementChild;

    let repsValue = defaultReps;
    let weightValue = defaultWeight;

    if (
      setNumber === null &&
      (repsValue === null || repsValue === undefined || repsValue === "") &&
      nearestPreviousRow
    ) {
      const prevSetNum = nearestPreviousRow.getAttribute("data-set-number");
      const prevRepsInput = document.getElementById(
        `paired${exerciseNum}-reps-${prevSetNum}`,
      );
      repsValue = prevRepsInput ? prevRepsInput.value : "";
    }

    if (
      setNumber === null &&
      (weightValue === null ||
        weightValue === undefined ||
        weightValue === "") &&
      nearestPreviousRow
    ) {
      const prevSetNum = nearestPreviousRow.getAttribute("data-set-number");
      const prevWeightInput = document.getElementById(
        `paired${exerciseNum}-weight-${prevSetNum}`,
      );
      weightValue = prevWeightInput ? prevWeightInput.value : "";
    }

    const row = document.createElement("div");
    row.className = "set-row";
    row.setAttribute("data-set-number", setNum);
    row.setAttribute("data-exercise", exerciseNum);

    row.innerHTML = `
            <div class="set-label">Set ${setNum}</div>
            <div class="input-group">
                <label for="paired${exerciseNum}-reps-${setNum}">Reps</label>
                <div class="input-with-controls">
                    <button type="button" class="btn-decrement" data-target="paired${exerciseNum}-reps-${setNum}" aria-label="Decrease reps">
                        <svg class="icon icon-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M5 12h14"/>
                        </svg>
                    </button>
                    <input type="number" id="paired${exerciseNum}-reps-${setNum}" inputmode="numeric" pattern="[0-9]*" enterkeyhint="next" value="${repsValue}" min="0" step="1" required>
                    <button type="button" class="btn-increment" data-target="paired${exerciseNum}-reps-${setNum}" aria-label="Increase reps">
                        <svg class="icon icon-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M12 5v14m-7-7h14"/>
                        </svg>
                    </button>
                    <button
                      type="button"
                      class="btn-fill-down"
                      data-fill-type="reps"
                      data-set="${setNum}"
                      data-exercise="${exerciseNum}"
                      aria-label="Fill reps from set ${setNum} down">
                        <svg class="icon icon-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M12 5v10"/>
                            <path stroke-linecap="round" stroke-linejoin="round" d="M8 11l4 4 4-4"/>
                        </svg>
                    </button>
                </div>
            </div>
            <div class="input-group">
                <label for="paired${exerciseNum}-weight-${setNum}">Weight (kg)</label>
                <div class="input-with-controls">
                    <button type="button" class="btn-decrement" data-target="paired${exerciseNum}-weight-${setNum}" aria-label="Decrease weight">
                        <svg class="icon icon-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M5 12h14"/>
                        </svg>
                    </button>
                    <input type="number" id="paired${exerciseNum}-weight-${setNum}" inputmode="decimal" enterkeyhint="done" value="${weightValue}" min="0" step="0.5">
                    <button type="button" class="btn-increment" data-target="paired${exerciseNum}-weight-${setNum}" aria-label="Increase weight">
                        <svg class="icon icon-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M12 5v14m-7-7h14"/>
                        </svg>
                    </button>
                    <button
                      type="button"
                      class="btn-fill-down"
                      data-fill-type="weight"
                      data-set="${setNum}"
                      data-exercise="${exerciseNum}"
                      aria-label="Fill weight from set ${setNum} down">
                        <svg class="icon icon-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M12 5v10"/>
                            <path stroke-linecap="round" stroke-linejoin="round" d="M8 11l4 4 4-4"/>
                        </svg>
                    </button>
                </div>
            </div>
            <div class="input-group">
                <label>&nbsp;</label>
                <div class="input-with-controls">
                    <button type="button" class="btn-remove" data-set="${setNum}" data-exercise="${exerciseNum}" aria-label="Remove set">
                        <svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/>
                        </svg>
                    </button>
                </div>
            </div>
        `;

    container.appendChild(row);

    // Add event listeners
    row.querySelectorAll(".btn-increment, .btn-decrement").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        const targetId = e.currentTarget.getAttribute("data-target");
        const input = document.getElementById(targetId);
        const step = parseFloat(input.step) || 1;
        const currentValue = parseFloat(input.value) || 0;

        if (e.currentTarget.classList.contains("btn-increment")) {
          input.value = currentValue + step;
        } else {
          input.value = Math.max(0, currentValue - step);
        }
      });
    });

    row.querySelector(".btn-remove").addEventListener("click", () => {
      row.remove();
      this.renumberPairedSets(exerciseNum);
    });

    // Add event listeners for fill-down buttons
    row.querySelectorAll(".btn-fill-down").forEach((btn) => {
      btn.addEventListener("click", () => {
        const setIndex = parseInt(btn.dataset.set, 10);
        const exerciseIndex = parseInt(btn.dataset.exercise, 10);
        this.fillDownPairedValue(btn.dataset.fillType, setIndex, exerciseIndex);
      });
    });
  }

  renumberPairedSets(exerciseNum) {
    const container = document.getElementById(
      `pairedSetsContainer${exerciseNum}`,
    );
    Array.from(container.children).forEach((row, index) => {
      const setNum = index + 1;
      row.setAttribute("data-set-number", setNum);
      row.querySelector(".set-label").textContent = `Set ${setNum}`;

      const repsInput = row.querySelector(
        `input[id^="paired${exerciseNum}-reps-"]`,
      );
      const weightInput = row.querySelector(
        `input[id^="paired${exerciseNum}-weight-"]`,
      );

      if (repsInput) {
        repsInput.id = `paired${exerciseNum}-reps-${setNum}`;
      }

      if (weightInput) {
        weightInput.id = `paired${exerciseNum}-weight-${setNum}`;
      }

      row
        .querySelectorAll('[data-target^="paired' + exerciseNum + '-reps-"]')
        .forEach((btn) => {
          btn.setAttribute(
            "data-target",
            `paired${exerciseNum}-reps-${setNum}`,
          );
        });

      row
        .querySelectorAll('[data-target^="paired' + exerciseNum + '-weight-"]')
        .forEach((btn) => {
          btn.setAttribute(
            "data-target",
            `paired${exerciseNum}-weight-${setNum}`,
          );
        });

      const removeBtn = row.querySelector(".btn-remove");
      if (removeBtn) {
        removeBtn.setAttribute("data-set", setNum);
      }

      row.querySelectorAll(".btn-fill-down").forEach((btn) => {
        btn.setAttribute("data-set", setNum);
        btn.setAttribute("data-exercise", exerciseNum);
        const labelType = btn.dataset.fillType === "weight" ? "weight" : "reps";
        btn.setAttribute(
          "aria-label",
          `Fill ${labelType} from set ${setNum} down`,
        );
      });
    });
  }

  fillDownPairedValue(inputType, startSetNum, exerciseNum) {
    const startIndex = parseInt(startSetNum, 10);
    const sourceInput = document.getElementById(
      `paired${exerciseNum}-${inputType}-${startIndex}`,
    );
    if (!sourceInput || Number.isNaN(startIndex)) return;

    const value = sourceInput.value;
    const container = document.getElementById(
      `pairedSetsContainer${exerciseNum}`,
    );

    Array.from(container.children).forEach((row) => {
      const rowNum = parseInt(row.getAttribute("data-set-number"), 10);
      if (rowNum > startIndex) {
        const targetInput = row.querySelector(
          `#paired${exerciseNum}-${inputType}-${rowNum}`,
        );
        if (targetInput) {
          targetInput.value = value;
        }
      }
    });
  }

  savePairedSession() {
    if (!this.pairedExercises || this.pairedExercises.length !== 2) return;

    const sessions = [];

    // Save session for exercise 1
    const sets1 = this.getPairedSets(1);
    if (sets1.length > 0) {
      sessions.push({
        id: Date.now(),
        workoutId: this.currentWorkout.id,
        workoutName: this.currentWorkout.name,
        exerciseName: this.pairedExercises[0].name,
        muscleGroup: this.pairedExercises[0].muscle_group,
        date: new Date().toISOString(),
        sets: sets1,
      });
    }

    // Save session for exercise 2 (add 1ms to ensure unique ID)
    const sets2 = this.getPairedSets(2);
    if (sets2.length > 0) {
      sessions.push({
        id: Date.now() + 1,
        workoutId: this.currentWorkout.id,
        workoutName: this.currentWorkout.name,
        exerciseName: this.pairedExercises[1].name,
        muscleGroup: this.pairedExercises[1].muscle_group,
        date: new Date().toISOString(),
        sets: sets2,
      });
    }

    if (sessions.length === 0) {
      alert("Please add at least one set to each exercise");
      return;
    }

    sessions.forEach((session) => {
      const number = session.exerciseName === this.pairedExercises[0].name ? 1 : 2;
      const rir = this.getRirValue(`pairedRirField${number}`);
      if (rir !== null) session.rir = rir;
    });

    this.sessions.push(...sessions);
    this.saveSessions();

    this.refreshInsights();

    this.updateSessionChecklist(this.currentWorkout);
    this.renderExerciseList();
    this.persistCurrentSession();

    this.showSuccessMessage("Both sessions saved");

    // Refresh the paired view
    this.showPairedExerciseDetail(
      this.pairedExercises[0],
      this.pairedExercises[1],
    );

    this.scrollToTop();
  }

  getPairedSets(exerciseNum) {
    const container = document.getElementById(
      `pairedSetsContainer${exerciseNum}`,
    );
    const sets = [];

    Array.from(container.children).forEach((row) => {
      const setNum = row.getAttribute("data-set-number");
      const reps = parseInt(
        document.getElementById(`paired${exerciseNum}-reps-${setNum}`).value,
      );
      const weightValue = document.getElementById(
        `paired${exerciseNum}-weight-${setNum}`,
      ).value;
      const weight = weightValue ? parseFloat(weightValue) : 0;

      if (!isNaN(reps)) {
        sets.push({ reps, weight_kg: weight });
      }
    });

    return sets;
  }

  renderPreviousSession(exercise) {
    const container = document.getElementById("previousSession");
    const lastSession = this.getLastSession(exercise.name);

    if (!lastSession) {
      container.innerHTML =
        '<p class="previous-session-empty">No previous session recorded</p>';
      return;
    }

    const sessionDiv = document.createElement("div");

    lastSession.sets.forEach((set, index) => {
      const setDiv = document.createElement("div");
      setDiv.className = "previous-set";

      const label = document.createElement("span");
      label.className = "previous-set-label";
      label.textContent = `Set ${index + 1}`;

      const values = document.createElement("span");
      values.className = "previous-set-values";
      values.textContent = this.formatSet(set);

      setDiv.appendChild(label);
      setDiv.appendChild(values);
      sessionDiv.appendChild(setDiv);
    });

    const meta = document.createElement("div");
    meta.className = "session-meta";
    const date = new Date(lastSession.date);
    meta.textContent = `Completed on ${this.formatDate(date)}${
      Number.isFinite(lastSession.rir)
        ? ` · ${this.formatRir(lastSession.rir)} in reserve`
        : ""
    }`;
    sessionDiv.appendChild(meta);

    container.innerHTML = "";
    container.appendChild(sessionDiv);
  }

  // ---- Reps in reserve (benchmark exercises only) ----

  // The five strength benchmarks are chosen on the insights page; only
  // those ask for reps in reserve, so ordinary logging stays as quick.
  isBenchmarkExercise(name) {
    if (typeof BenchmarkData === "undefined") return false;
    const key = ExerciseNames.key(name);
    const candidates = BenchmarkData.candidatesFromSessions(this.sessions);
    // Include an exercise that has never been logged, so its very first
    // session can carry reps in reserve too.
    if (!candidates.some((candidate) => candidate.key === key)) {
      candidates.push({ key, name: String(name).trim(), sessions: 0, lastTs: 0 });
    }
    return BenchmarkData.resolveStrength(
      BenchmarkData.readLog(localStorage),
      candidates,
    ).some((slot) => slot.key === key);
  }

  formatRir(value) {
    return value >= 4 ? "4+" : String(value);
  }

  renderRirField(containerId, exercise) {
    const field = document.getElementById(containerId);
    if (!field) return;
    const show = this.isBenchmarkExercise(exercise.name);
    field.classList.toggle("hidden", !show);
    field.innerHTML = "";
    if (!show) return;

    const last = this.getLastSession(exercise.name);
    const lastTime =
      last && Number.isFinite(last.rir)
        ? ` Last time: ${this.formatRir(last.rir)}.`
        : "";
    field.innerHTML = `
      <p class="rir-title">Reps in reserve <span class="rir-tag">Benchmark</span></p>
      <p class="rir-hint">On your first working set, how many more reps could you have done?${lastTime}</p>
      <div class="rir-options" role="group" aria-label="Reps in reserve on the first working set">
        ${[0, 1, 2, 3, 4]
          .map(
            (n) =>
              `<button type="button" class="rir-option" data-rir="${n}" aria-pressed="false">${this.formatRir(n)}</button>`,
          )
          .join("")}
      </div>`;
    const options = Array.from(field.querySelectorAll(".rir-option"));
    options.forEach((option) => {
      option.addEventListener("click", () => {
        const selected = option.getAttribute("aria-pressed") !== "true";
        options.forEach((other) => other.setAttribute("aria-pressed", "false"));
        option.setAttribute("aria-pressed", String(selected));
      });
    });
  }

  // null when the field is hidden or nothing was chosen (it is optional).
  getRirValue(containerId) {
    const pressed = document.querySelector(
      `#${containerId} .rir-option[aria-pressed="true"]`,
    );
    return pressed ? Number(pressed.dataset.rir) : null;
  }

  renderSessionForm(exercise) {
    const container = document.getElementById("setsContainer");
    container.innerHTML = "";

    const lastSession = this.getLastSession(exercise.name);
    const defaultSets = lastSession
      ? lastSession.sets.length
      : exercise.sets || 3;

    // Create initial sets based on previous session or default
    for (let i = 0; i < defaultSets; i++) {
      let defaultReps = exercise.reps;
      let defaultWeight = exercise.weight_kg;

      // Inherit from last session if available
      if (lastSession && lastSession.sets[i]) {
        defaultReps = lastSession.sets[i].reps;
        defaultWeight = lastSession.sets[i].weight_kg;
      }

      this.addSetRow(i + 1, defaultReps, defaultWeight);
    }
  }

  addWarmupSets() {
    if (!this.currentExercise) return;
    if (this.warmupAdded) {
      this.showSuccessMessage("Warmup already added");
      return;
    }

    const baseWeight = this.currentExercise.weight_kg || 20;
    const baseReps = this.currentExercise.reps || 8;

    const container = document.getElementById("setsContainer");
    const insertBefore = container.firstChild;

    [0.5, 0.7]
      .slice()
      .reverse()
      .forEach((ratio) => {
        const warmupWeight = Math.max(
          0,
          parseFloat((baseWeight * ratio).toFixed(1)),
        );
        this.addSetRow(null, baseReps, warmupWeight, insertBefore);
      });

    this.warmupAdded = true;
    this.renumberSets();
    document.getElementById("sessionForm").scrollIntoView({
      behavior: "smooth",
    });
    this.showSuccessMessage("Warmup block added. Tweak the weights as needed.");
  }

  addSetRow(
    setNumber = null,
    defaultReps = null,
    defaultWeight = null,
    insertBefore = null,
  ) {
    const container = document.getElementById("setsContainer");
    const currentSetCount = container.children.length;
    const setNum = setNumber || currentSetCount + 1;

    const nearestPreviousRow = insertBefore
      ? insertBefore.previousElementSibling
      : container.lastElementChild;

    let repsValue = defaultReps;
    let weightValue = defaultWeight;

    if (
      !insertBefore &&
      (repsValue === null || repsValue === undefined || repsValue === "") &&
      nearestPreviousRow
    ) {
      const prevSetNum = nearestPreviousRow.getAttribute("data-set-number");
      const prevRepsInput = document.getElementById(`reps-${prevSetNum}`);
      repsValue = prevRepsInput ? prevRepsInput.value : "";
    }

    if (
      !insertBefore &&
      (weightValue === null ||
        weightValue === undefined ||
        weightValue === "") &&
      nearestPreviousRow
    ) {
      const prevSetNum = nearestPreviousRow.getAttribute("data-set-number");
      const prevWeightInput = document.getElementById(`weight-${prevSetNum}`);
      weightValue = prevWeightInput ? prevWeightInput.value : "";
    }

    const row = document.createElement("div");
    row.className = "set-row";
    row.setAttribute("data-set-number", setNum);

    row.innerHTML = `
            <div class="set-label">Set ${setNum}</div>
            <div class="input-group">
                <label for="reps-${setNum}">Reps</label>
                <div class="input-with-controls">
                    <button type="button" class="btn-decrement" data-target="reps-${setNum}" aria-label="Decrease reps">
                        <svg class="icon icon-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M5 12h14"/>
                        </svg>
                    </button>
                    <input type="number" id="reps-${setNum}" name="reps-${setNum}" inputmode="numeric" pattern="[0-9]*" enterkeyhint="next" value="${repsValue ?? ""}" min="0" step="1" required>
                    <button type="button" class="btn-increment" data-target="reps-${setNum}" aria-label="Increase reps">
                        <svg class="icon icon-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M12 5v14m-7-7h14"/>
                        </svg>
                    </button>
                    <button
                      type="button"
                      class="btn-fill-down"
                      data-fill-type="reps"
                      data-set="${setNum}"
                      aria-label="Fill reps from set ${setNum} down">
                        <svg class="icon icon-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M12 5v10"/>
                            <path stroke-linecap="round" stroke-linejoin="round" d="M8 11l4 4 4-4"/>
                        </svg>
                    </button>
                </div>
            </div>
            <div class="input-group">
                <label for="weight-${setNum}">Weight (kg)</label>
                <div class="input-with-controls">
                    <button type="button" class="btn-decrement" data-target="weight-${setNum}" aria-label="Decrease weight">
                        <svg class="icon icon-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M5 12h14"/>
                        </svg>
                    </button>
                    <input type="number" id="weight-${setNum}" name="weight-${setNum}" inputmode="decimal" enterkeyhint="done" value="${weightValue ?? ""}" min="0" step="0.5">
                    <button type="button" class="btn-increment" data-target="weight-${setNum}" aria-label="Increase weight">
                        <svg class="icon icon-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M12 5v14m-7-7h14"/>
                        </svg>
                    </button>
                    <button
                      type="button"
                      class="btn-fill-down"
                      data-fill-type="weight"
                      data-set="${setNum}"
                      aria-label="Fill weight from set ${setNum} down">
                        <svg class="icon icon-xs" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M12 5v10"/>
                            <path stroke-linecap="round" stroke-linejoin="round" d="M8 11l4 4 4-4"/>
                        </svg>
                    </button>
                </div>
            </div>
            <div class="input-group">
                <label>&nbsp;</label>
                <div class="input-with-controls">
                    <button type="button" class="btn-remove" data-set="${setNum}" aria-label="Remove set">
                        <svg class="icon icon-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/>
                        </svg>
                    </button>
                </div>
            </div>
        `;

    if (insertBefore) {
      container.insertBefore(row, insertBefore);
    } else {
      container.appendChild(row);
    }

    // Add event listeners for increment/decrement buttons
    row.querySelectorAll(".btn-increment, .btn-decrement").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        const targetId = e.currentTarget.getAttribute("data-target");
        const input = document.getElementById(targetId);
        const step = parseFloat(input.step) || 1;
        const currentValue = parseFloat(input.value) || 0;

        if (e.currentTarget.classList.contains("btn-increment")) {
          input.value = currentValue + step;
        } else {
          input.value = Math.max(0, currentValue - step);
        }
      });
    });

    // Add event listener for remove button
    row.querySelector(".btn-remove").addEventListener("click", () => {
      row.remove();
      this.renumberSets();
    });

    // Add event listeners for fill-down buttons
    row.querySelectorAll(".btn-fill-down").forEach((btn) => {
      btn.addEventListener("click", () => {
        const setIndex = parseInt(btn.dataset.set, 10);
        this.fillDownValue(btn.dataset.fillType, setIndex);
      });
    });
  }

  renumberSets() {
    const container = document.getElementById("setsContainer");
    Array.from(container.children).forEach((row, index) => {
      const setNum = index + 1;
      row.setAttribute("data-set-number", setNum);
      row.querySelector(".set-label").textContent = `Set ${setNum}`;

      const repsInput = row.querySelector('input[id^="reps-"]');
      const weightInput = row.querySelector('input[id^="weight-"]');

      if (repsInput) {
        repsInput.id = `reps-${setNum}`;
        repsInput.name = `reps-${setNum}`;
      }

      if (weightInput) {
        weightInput.id = `weight-${setNum}`;
        weightInput.name = `weight-${setNum}`;
      }

      row.querySelectorAll('[data-target^="reps-"]').forEach((btn) => {
        btn.setAttribute("data-target", `reps-${setNum}`);
      });

      row.querySelectorAll('[data-target^="weight-"]').forEach((btn) => {
        btn.setAttribute("data-target", `weight-${setNum}`);
      });

      const removeBtn = row.querySelector(".btn-remove");
      if (removeBtn) {
        removeBtn.setAttribute("data-set", setNum);
      }

      row.querySelectorAll(".btn-fill-down").forEach((btn) => {
        btn.setAttribute("data-set", setNum);
        const labelType = btn.dataset.fillType === "weight" ? "weight" : "reps";
        btn.setAttribute(
          "aria-label",
          `Fill ${labelType} from set ${setNum} down`,
        );
      });
    });
  }

  fillDownValue(inputType, startSetNum) {
    const startIndex = parseInt(startSetNum, 10);
    const sourceInput = document.getElementById(`${inputType}-${startIndex}`);
    if (!sourceInput || Number.isNaN(startIndex)) return;

    const value = sourceInput.value;
    const container = document.getElementById("setsContainer");

    Array.from(container.children).forEach((row) => {
      const rowNum = parseInt(row.getAttribute("data-set-number"), 10);
      if (rowNum > startIndex) {
        const targetInput = row.querySelector(`#${inputType}-${rowNum}`);
        if (targetInput) {
          targetInput.value = value;
        }
      }
    });
  }

  saveSession() {
    const container = document.getElementById("setsContainer");
    const sets = [];

    Array.from(container.children).forEach((row) => {
      const setNum = row.getAttribute("data-set-number");
      const reps = parseInt(document.getElementById(`reps-${setNum}`).value);
      const weightValue = document.getElementById(`weight-${setNum}`).value;
      const weight = weightValue ? parseFloat(weightValue) : 0;

      if (!isNaN(reps)) {
        sets.push({ reps, weight_kg: weight });
      }
    });

    if (sets.length === 0) {
      alert("Please add at least one set");
      return;
    }

    const session = {
      id: Date.now(),
      workoutId: this.currentWorkout.id,
      workoutName: this.currentWorkout.name,
      exerciseName: this.currentExercise.name,
      muscleGroup: this.currentExercise.muscle_group,
      date: new Date().toISOString(),
      sets: sets,
    };

    session.totalVolume = this.calculateVolume(sets);
    session.pr = this.getPrFlags(this.currentExercise.name, sets);
    const rir = this.getRirValue("rirField");
    if (rir !== null) session.rir = rir;

    this.sessions.push(session);
    this.saveSessions();
    this.refreshInsights();

    // Refresh the view
    this.showExerciseDetail(this.currentExercise);

    this.showSessionSummary(session);

    this.scrollToTop();

    // Show success feedback
    this.showSuccessMessage("Session saved");
  }

  // "10 reps × 25 kg", or just "10 reps" for a bodyweight set.
  formatSet(set) {
    return set.weight_kg > 0
      ? `${set.reps} reps × ${set.weight_kg} kg`
      : `${set.reps} reps`;
  }

  // Weighted work reads as volume; bodyweight work (zero volume) as reps.
  formatLoad(volume, reps) {
    return volume > 0
      ? `${volume.toFixed(1)} kg-reps`
      : `${reps || 0} reps`;
  }

  calculateVolume(sets) {
    return sets.reduce(
      (sum, set) => sum + (set.reps || 0) * (set.weight_kg || 0),
      0,
    );
  }

  getPrFlags(exerciseName, newSets) {
    const history = this.sessions.filter(
      (s) => s.exerciseName === exerciseName,
    );

    if (history.length === 0) {
      return { weight: false, volume: false };
    }

    const newMaxWeight = Math.max(
      0,
      ...newSets.map((set) => set.weight_kg || 0),
    );
    const newVolume = this.calculateVolume(newSets);

    const previousMaxWeight = history.reduce((max, session) => {
      const sessionMax = Math.max(
        0,
        ...(session.sets || []).map((set) => set.weight_kg || 0),
      );
      return Math.max(max, sessionMax);
    }, 0);

    const previousMaxVolume = history.reduce(
      (max, session) => Math.max(max, this.calculateVolume(session.sets || [])),
      0,
    );

    return {
      weight: newMaxWeight > previousMaxWeight,
      volume: newVolume > previousMaxVolume,
    };
  }

  showSessionSummary(session) {
    const summary = document.getElementById("sessionSummary");
    if (!summary) return;

    const volume = session.totalVolume || this.calculateVolume(session.sets);
    const prBadges = [];
    if (session.pr?.weight) prBadges.push("Heaviest set PR");
    if (session.pr?.volume) prBadges.push("Highest volume");

    summary.innerHTML = `
      <div class="session-summary-details">
        <p class="session-summary-title">Session saved</p>
        <p class="session-summary-meta">${
          session.sets.length
        } sets · ${this.formatLoad(
          volume,
          session.sets.reduce((sum, set) => sum + (set.reps || 0), 0),
        )} total</p>
      </div>
      <div>
        ${prBadges
          .map(
            (badge) => `<span class="pr-badge" aria-label="PR">${badge}</span>`,
          )
          .join(" ")}
      </div>
    `;

    summary.classList.remove("hidden");
  }

  renderSessionHistory(exercise) {
    const container = document.getElementById("sessionHistory");
    const history = this.getSessionHistory(exercise.name);

    if (history.length === 0) {
      container.innerHTML =
        '<p class="session-history-empty">No session history yet</p>';
      return;
    }

    container.innerHTML = "";

    // Show last 5 sessions
    history.slice(0, 5).forEach((session) => {
      const item = document.createElement("div");
      item.className = "history-item";

      const date = document.createElement("div");
      date.className = "history-item-date";
      date.textContent = this.formatDate(new Date(session.date));

      if (session.pr?.weight || session.pr?.volume) {
        const pr = document.createElement("div");
        pr.className = "history-item-pr";
        pr.textContent = `${session.pr.weight ? "Weight PR" : ""} ${
          session.pr.volume ? "Volume PR" : ""
        }`.trim();
        date.appendChild(pr);
      }

      const setsDiv = document.createElement("div");
      setsDiv.className = "history-item-sets";

      session.sets.forEach((set, index) => {
        const setDiv = document.createElement("div");
        setDiv.className = "history-set";

        const label = document.createElement("span");
        label.className = "history-set-label";
        label.textContent = `Set ${index + 1}`;

        const values = document.createElement("span");
        values.className = "history-set-values";
        values.textContent = this.formatSet(set);

        setDiv.appendChild(label);
        setDiv.appendChild(values);
        setsDiv.appendChild(setDiv);
      });

      item.appendChild(date);
      item.appendChild(setsDiv);
      container.appendChild(item);
    });
  }

  // ============================================
  // Workout History & Sharing
  // ============================================

  // A workout's logged sets from one day.
  getSessionsForDay(workoutId, dayKey) {
    return this.sessions.filter(
      (s) =>
        s.workoutId === workoutId &&
        s.sets?.length > 0 &&
        this.getLocalDateKey(new Date(s.date)) === dayKey,
    );
  }

  // The Workout History record for one day of a workout, made from its sets.
  buildWorkoutSummary(workout, daySessions, date, plannedCount) {
    const exerciseMap = new Map();

    daySessions.forEach((session) => {
      const existing = exerciseMap.get(session.exerciseName) || {
        name: session.exerciseName,
        muscleGroup: session.muscleGroup,
        sets: 0,
        reps: 0,
        volume: 0,
      };

      const sessionReps = (session.sets || []).reduce(
        (sum, set) => sum + (set.reps || 0),
        0,
      );
      const sessionVolume = this.calculateVolume(session.sets || []);

      existing.sets += (session.sets || []).length;
      existing.reps += sessionReps;
      existing.volume += sessionVolume;

      exerciseMap.set(session.exerciseName, existing);
    });

    const exercises = Array.from(exerciseMap.values());

    const summary = {
      id: Date.now(),
      workoutId: workout.id,
      workoutName: workout.name,
      date,
      exercises,
      totalSets: exercises.reduce((sum, ex) => sum + ex.sets, 0),
      totalVolume:
        Math.round(exercises.reduce((sum, ex) => sum + ex.volume, 0) * 10) / 10,
      totalReps: exercises.reduce((sum, ex) => sum + ex.reps, 0),
      completionPct:
        plannedCount === 0
          ? 0
          : Math.round((exercises.length / plannedCount) * 100),
    };

    summary.headline = this.buildWorkoutHeadline(summary);
    return summary;
  }

  // "Mark Thu as finished" in This week: for a past day that has logged sets
  // but no Workout History record. Keeps the day it was done on, and adds no
  // sets. Not sent to Google Sheets, which may already have them.
  finishPastWorkout(workoutId, dayKey) {
    const workout = this.workouts.find((w) => w.id === workoutId);
    const daySessions = this.getSessionsForDay(workoutId, dayKey);
    if (!workout || daySessions.length === 0) return;
    const alreadyFinished = this.workoutHistory.some(
      (entry) =>
        entry.workoutId === workoutId &&
        this.getLocalDateKey(new Date(entry.date)) === dayKey,
    );
    if (alreadyFinished) return;

    const lastSet = Math.max(...daySessions.map((s) => new Date(s.date).getTime()));
    const summary = this.buildWorkoutSummary(
      workout,
      daySessions,
      new Date(lastSet).toISOString(),
      (workout.exercises || []).length,
    );
    this.workoutHistory.push(summary);
    this.workoutHistory.sort((a, b) => new Date(b.date) - new Date(a.date));
    this.saveWorkoutHistory();
    this.refreshInsights();
    this.renderWorkoutList();
    this.showSuccessMessage("Workout saved to history");
  }

  endCurrentWorkoutSession() {
    if (!this.currentWorkout) return;

    const todayKey = this.getLocalDateKey();
    const todaysSessions = this.getSessionsForDay(this.currentWorkout.id, todayKey);
    const summary = this.buildWorkoutSummary(
      this.currentWorkout,
      todaysSessions,
      new Date().toISOString(),
      this.getActiveSessionExercises().length,
    );

    const existingIndex = this.workoutHistory.findIndex(
      (entry) =>
        entry.workoutId === summary.workoutId &&
        this.getLocalDateKey(new Date(entry.date)) === todayKey,
    );

    if (existingIndex !== -1) {
      this.workoutHistory.splice(existingIndex, 1);
    }

    this.workoutHistory.unshift(summary);
    this.saveWorkoutHistory();
    this.selectedHistoryId = summary.id;

    this.refreshInsights();

    this.showSuccessMessage("Workout saved to history");

    // Auto-sync to Google Sheets if enabled
    if (this.googleSheetsAutoSync && this.googleSheetsUrl) {
      this.syncWorkoutToSheets(summary, todaysSessions);
    }

    // Auto-push to Google Drive if enabled
    if (this.driveAutoSync && this.driveClientId) {
      this._driveAutoSyncNow();
    }

    this.clearPersistedSession(this.currentWorkout.id);
    this.openHistoryView(summary.id);
  }

  buildWorkoutHeadline(summary) {
    if (summary.totalVolume > 0) {
      return `Moved ${summary.totalVolume.toFixed(1)} kg-reps across ${
        summary.totalSets
      } sets`;
    }

    if (summary.totalSets > 0) {
      return `${summary.totalSets} sets logged. Momentum rising.`;
    }

    return "Logged a check-in. The streak counts.";
  }

  openHistoryView(selectedId = null) {
    this.showView("workoutHistoryView");
    this.renderWorkoutHistoryList(selectedId || this.selectedHistoryId);
  }

  openHistoryForDate(dateKey) {
    const match = this.workoutHistory.find(
      (entry) => this.getLocalDateKey(new Date(entry.date)) === dateKey,
    );

    if (match) {
      this.selectedHistoryId = match.id;
      this.openHistoryView(match.id);
      return;
    }

    this.openHistoryView();
    this.showSuccessMessage("No saved workout for that day yet");
  }

  renderWorkoutHistoryList(selectedId = null) {
    const list = document.getElementById("workoutHistoryList");
    const count = document.getElementById("historyCount");

    if (!list) return;

    list.innerHTML = "";
    const hasEntries = this.workoutHistory.length > 0;
    if (count) {
      count.textContent = hasEntries
        ? `${this.workoutHistory.length} saved`
        : "Nothing yet";
    }

    if (!hasEntries) {
      this.selectedHistoryId = null;
      this.renderWorkoutHistoryDetail(null);
      return;
    }

    const targetId = selectedId || this.workoutHistory[0].id;
    this.selectedHistoryId = targetId;

    this.workoutHistory.forEach((entry) => {
      const exerciseCount = entry.exercises?.length || 0;
      const item = document.createElement("button");
      item.className = "history-list-item";
      item.type = "button";
      item.setAttribute(
        "aria-label",
        `${entry.workoutName} on ${this.formatDate(new Date(entry.date))}`,
      );

      if (entry.id === targetId) {
        item.classList.add("active");
      }

      const title = document.createElement("div");
      title.className = "history-list-title";
      title.textContent = entry.workoutName;

      const meta = document.createElement("div");
      meta.className = "history-list-meta";
      meta.textContent = `${this.formatDate(
        new Date(entry.date),
      )} · ${exerciseCount} exercise${exerciseCount === 1 ? "" : "s"}`;

      const stats = document.createElement("div");
      stats.className = "history-list-stats";
      stats.innerHTML = `
        <span>${entry.totalSets || 0} sets</span>
        <span>${this.formatLoad(entry.totalVolume, entry.totalReps)}</span>
      `;

      item.appendChild(title);
      item.appendChild(meta);
      item.appendChild(stats);

      item.addEventListener("click", () => {
        this.selectedHistoryId = entry.id;
        this.renderWorkoutHistoryList(entry.id);
      });

      list.appendChild(item);
    });

    const selectedEntry = this.workoutHistory.find((e) => e.id === targetId);
    this.renderWorkoutHistoryDetail(selectedEntry || null);
  }

  renderWorkoutHistoryDetail(entry) {
    const detail = document.getElementById("historyDetail");
    const empty = document.getElementById("historyEmptyState");

    if (!detail) return;

    if (!entry) {
      detail.classList.add("hidden");
      if (empty) empty.classList.remove("hidden");
      return;
    }

    detail.classList.remove("hidden");
    if (empty) empty.classList.add("hidden");

    const mood = document.getElementById("historyDetailMood");
    const title = document.getElementById("historyDetailTitle");
    const date = document.getElementById("historyDetailDate");
    const chips = document.getElementById("historyStatChips");
    const funFact = document.getElementById("historyFunFact");
    const exerciseGrid = document.getElementById("historyExerciseGrid");
    const volumeChart = document.getElementById("historyVolumeChart");
    const volumeLegend = document.getElementById("historyVolumeLegend");
    const repsChart = document.getElementById("historyRepsChart");
    const repsLegend = document.getElementById("historyRepsLegend");
    const milestones = document.getElementById("historyMilestones");
    const quoteEl = document.getElementById("historyQuote");
    const exercises = entry.exercises || [];

    if (mood) mood.textContent = this.getHistoryMood(entry);
    if (title) title.textContent = entry.workoutName;
    if (date) date.textContent = this.formatDate(new Date(entry.date));

    if (chips) {
      chips.innerHTML = "";
      [
        `${entry.totalSets || 0} sets`,
        this.formatLoad(entry.totalVolume, entry.totalReps),
        `${exercises.length} exercise${exercises.length === 1 ? "" : "s"}`,
      ].forEach((text) => {
        const pill = document.createElement("span");
        pill.className = "pill pill-soft";
        pill.textContent = text;
        chips.appendChild(pill);
      });
    }

    if (funFact) {
      funFact.textContent = entry.headline || this.buildWorkoutHeadline(entry);
    }

    this.renderMuscleChart(
      volumeChart,
      volumeLegend,
      this.getVolumeByMuscle(exercises),
      "kg-reps",
    );
    this.renderMuscleChart(
      repsChart,
      repsLegend,
      this.getRepsByMuscle(exercises),
      "reps",
      "Track reps to see how bodyweight work stacks up.",
    );

    if (milestones) {
      const historyForWorkout = this.workoutHistory.filter(
        (s) => s.workoutId === entry.workoutId,
      );
      const totalRuns = historyForWorkout.length;
      const previousRun = historyForWorkout
        .filter((run) => run.id !== entry.id)
        .sort((a, b) => new Date(b.date) - new Date(a.date))[0];
      const firstRun = historyForWorkout
        .slice()
        .sort((a, b) => new Date(a.date) - new Date(b.date))[0];
      const topMuscle = this.getVolumeByMuscle(exercises)[0];

      milestones.innerHTML = "";

      const stats = [
        {
          label: "Session count",
          value: totalRuns === 1 ? "Debut session" : `${totalRuns} total runs`,
          sub: firstRun
            ? `Started ${this.formatDate(new Date(firstRun.date))}`
            : "Log this workout to start tracking",
        },
        {
          label: "Last completed",
          value: previousRun
            ? this.formatRelativeDay(previousRun.date, entry.date)
            : "First time",
          sub: previousRun
            ? this.formatDate(new Date(previousRun.date))
            : "No earlier record",
        },
        {
          label: "Body-part MVP",
          value: topMuscle ? topMuscle.muscle : "Full body",
          sub: topMuscle
            ? `${topMuscle.volume.toFixed(1)} kg-reps of focus`
            : "Add sets to see the breakdown",
        },
      ];

      stats.forEach((stat) => {
        const card = document.createElement("div");
        card.className = "milestone-card";
        card.innerHTML = `
          <p class="milestone-label">${stat.label}</p>
          <p class="milestone-value">${stat.value}</p>
          <p class="milestone-sub">${stat.sub}</p>
        `;
        milestones.appendChild(card);
      });
    }

    if (quoteEl) {
      const quote = this.getRandomQuote();
      if (quote) {
        quoteEl.innerHTML = `<span class="quote-mark">&ldquo;</span>${quote.text}<span class="quote-mark">&rdquo;</span> <span class="quote-attribution">${quote.author}</span>`;
      } else {
        quoteEl.textContent = "";
      }
    }

    if (exerciseGrid) {
      exerciseGrid.innerHTML = "";
      if (exercises.length === 0) {
        exerciseGrid.innerHTML =
          '<p class="history-empty-body">No sets logged today. Count it as a recovery check-in.</p>';
      } else {
        const sorted = exercises
          .slice()
          .sort((a, b) => (b.volume || 0) - (a.volume || 0));
        sorted.forEach((exercise) => {
          const card = document.createElement("div");
          card.className = "history-exercise-card";

          card.innerHTML = `
            <div class="history-exercise-top">
              <p class="history-exercise-name">${exercise.name}</p>
              <span class="pill pill-soft">${exercise.muscleGroup || ""}</span>
            </div>
            <p class="history-exercise-meta">${exercise.sets || 0} sets · ${
              exercise.reps || 0
            } reps${
              exercise.volume > 0
                ? ` · ${exercise.volume.toFixed(1)} kg-reps`
                : ""
            }</p>
          `;

          exerciseGrid.appendChild(card);
        });
      }
    }

    const previewUrl = this.generateWorkoutShareCard(entry);
    this.setHistorySharePreview(previewUrl);
  }

  getHistoryMood(entry) {
    if (!entry) return "";
    if (entry.totalVolume > 0) return "Strength day";
    if (entry.totalSets > 0) return "Logged and loaded";
    return "Mindful check-in";
  }

  generateWorkoutShareCard(entry) {
    const width = 1080;
    const padding = 48;
    const chartHeight = 320;
    const chartsY = 280;
    const listStartY = chartsY + chartHeight + 56;
    const rowHeight = 82;
    const exercises = entry.exercises || [];
    const rows = Math.max(Math.ceil(exercises.length / 2), 1);
    const gridHeight = exercises.length ? rows * rowHeight : 96;
    const footerHeight = 96;
    const height = listStartY + gridHeight + footerHeight;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");

    // Background
    const gradient = ctx.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, "#0f172a");
    gradient.addColorStop(1, "#111827");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);

    // Accent overlay
    ctx.fillStyle = "rgba(79, 70, 229, 0.08)";
    ctx.beginPath();
    ctx.ellipse(width * 0.7, 260, 320, 180, 0.3, 0, Math.PI * 2);
    ctx.fill();

    // Header
    ctx.fillStyle = "#a5b4fc";
    ctx.font = "26px Inter, sans-serif";
    ctx.fillText(this.formatDate(new Date(entry.date)), padding, 64);

    ctx.fillStyle = "#f8fafc";
    ctx.font = "42px Inter, sans-serif";
    this.drawTruncatedText(
      ctx,
      entry.workoutName,
      padding,
      108,
      width - padding * 2,
    );

    ctx.font = "22px Inter, sans-serif";
    ctx.fillStyle = "#cbd5e1";
    this.drawTruncatedText(
      ctx,
      entry.headline || this.buildWorkoutHeadline(entry),
      padding,
      146,
      width - padding * 2,
    );

    // Stats row
    const stats = [
      { label: "Sets", value: entry.totalSets || 0 },
      {
        label: "Volume",
        value: `${(entry.totalVolume || 0).toFixed(1)} kg-reps`,
      },
      {
        label: "Exercises",
        value: `${exercises.length} ${
          exercises.length === 1 ? "movement" : "movements"
        }`,
      },
    ];

    ctx.font = "18px Inter, sans-serif";
    stats.forEach((stat, index) => {
      const x = padding + index * 220;
      ctx.fillStyle = "rgba(255,255,255,0.06)";
      this.drawRoundedRect(ctx, x - 12, 180, 200, 70, 12);
      ctx.fillStyle = "#cbd5e1";
      ctx.fillText(stat.label, x, 206);
      ctx.fillStyle = "#f8fafc";
      ctx.font = "26px Inter, sans-serif";
      ctx.fillText(stat.value, x, 236);
      ctx.font = "18px Inter, sans-serif";
    });

    // Charts
    const chartWidth = (width - padding * 2 - 32) / 2;
    const volumeData = this.getVolumeByMuscle(exercises);
    const repData = this.getRepsByMuscle(exercises);
    this.drawShareChart(ctx, volumeData, {
      x: padding,
      y: chartsY,
      width: chartWidth,
      height: chartHeight,
      title: "Weighted volume",
      unit: "kg-reps",
      emptyText: "Add loaded lifts to see volume share.",
    });
    this.drawShareChart(ctx, repData, {
      x: padding + chartWidth + 32,
      y: chartsY,
      width: chartWidth,
      height: chartHeight,
      title: "Reps completed",
      unit: "reps",
      emptyText: "Track bodyweight moves to unlock this view.",
    });

    // Exercise grid (all exercises)
    this.drawExerciseGrid(ctx, exercises, {
      x: padding,
      y: listStartY,
      width: width - padding * 2,
    });

    // Footer
    ctx.fillStyle = "#94a3b8";
    ctx.font = "18px Inter, sans-serif";
    ctx.fillText("Workout Tracker • Shareable recap", padding, height - 32);

    return canvas.toDataURL("image/png");
  }

  setHistorySharePreview(dataUrl) {
    const preview = document.getElementById("historySharePreview");
    if (preview) {
      preview.src = dataUrl;
    }
    this.latestShareDataUrl = dataUrl;
  }

  exportSelectedWorkoutShareCard() {
    const entry = this.workoutHistory.find(
      (item) => item.id === this.selectedHistoryId,
    );
    if (!entry) return;

    const dataUrl = this.generateWorkoutShareCard(entry);
    const link = document.createElement("a");
    link.href = dataUrl;
    const dateStr = this.getLocalDateKey(new Date(entry.date));
    link.download = `${entry.workoutName}-${dateStr}-recap.png`;
    link.click();
    this.setHistorySharePreview(dataUrl);
    this.showSuccessMessage("Recap image exported");
  }

  async copySelectedWorkoutShareCard() {
    const entry = this.workoutHistory.find(
      (item) => item.id === this.selectedHistoryId,
    );
    if (!entry) return;

    const dataUrl = this.generateWorkoutShareCard(entry);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(dataUrl);
        this.showSuccessMessage("Copied image data URL to clipboard");
      } else {
        this.showSuccessMessage("Copy not supported in this browser");
      }
    } catch (error) {
      console.error("Copy failed", error);
      this.showSuccessMessage("Unable to copy right now");
    }
    this.setHistorySharePreview(dataUrl);
  }

  drawRoundedRect(ctx, x, y, width, height, radius = 12) {
    const r = Math.min(radius, height / 2, width / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + width - r, y);
    ctx.quadraticCurveTo(x + width, y, x + width, y + r);
    ctx.lineTo(x + width, y + height - r);
    ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
    ctx.lineTo(x + r, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
    ctx.fill();
  }

  drawTruncatedText(ctx, text, x, y, maxWidth) {
    if (ctx.measureText(text).width <= maxWidth) {
      ctx.fillText(text, x, y);
      return;
    }

    let truncated = text;
    while (
      ctx.measureText(`${truncated}…`).width > maxWidth &&
      truncated.length > 0
    ) {
      truncated = truncated.slice(0, -1);
    }
    ctx.fillText(`${truncated}…`, x, y);
  }

  drawShareChart(ctx, data, options) {
    const { x, y, width, title, unit, emptyText } = options;
    ctx.save();
    ctx.fillStyle = "#cbd5e1";
    ctx.font = "18px Inter, sans-serif";
    ctx.fillText(title, x, y);

    const items = data.slice(0, 5);
    if (!items.length || items.every((item) => !item.value)) {
      ctx.fillStyle = "#6b7280";
      ctx.font = "16px Inter, sans-serif";
      ctx.fillText(emptyText, x, y + 32);
      ctx.restore();
      return;
    }

    const maxValue = Math.max(...items.map((item) => item.value), 1);
    const totalValue = items.reduce((sum, item) => sum + item.value, 0);
    const barHeight = 26;
    const spacing = 52;

    items.forEach((item, index) => {
      const barY = y + 30 + index * spacing;
      const gradient = ctx.createLinearGradient(x, barY, x + width, barY);
      gradient.addColorStop(0, `hsl(${200 + index * 18}, 82%, 72%)`);
      gradient.addColorStop(1, `hsl(${280 + index * 16}, 88%, 74%)`);

      const label = this.truncateForWidth(ctx, item.muscle, width - 80);
      ctx.fillStyle = "#e2e8f0";
      ctx.font = "17px Inter, sans-serif";
      ctx.fillText(label, x, barY);

      ctx.font = "14px Inter, sans-serif";
      ctx.fillStyle = "#cbd5e1";
      const valueText =
        unit === "reps"
          ? `${Math.round(item.value)} ${unit}`
          : `${item.value.toFixed(1)} ${unit}`;
      ctx.fillText(valueText, x + width - 140, barY);

      // Track
      ctx.fillStyle = "rgba(255,255,255,0.06)";
      this.drawRoundedRect(ctx, x, barY + 10, width, barHeight, 10);

      // Fill
      ctx.fillStyle = gradient;
      this.drawRoundedRect(
        ctx,
        x,
        barY + 10,
        Math.max((item.value / maxValue) * width, 6),
        barHeight,
        10,
      );

      ctx.fillStyle = "#f8fafc";
      ctx.font = "14px Inter, sans-serif";
      ctx.fillText(
        `${Math.round((item.value / totalValue) * 100)}%`,
        x + width - 48,
        barY + 28,
      );
    });
    ctx.restore();
  }

  truncateForWidth(ctx, text, maxWidth) {
    if (ctx.measureText(text).width <= maxWidth) return text;

    let truncated = text;
    while (
      ctx.measureText(`${truncated}…`).width > maxWidth &&
      truncated.length > 0
    ) {
      truncated = truncated.slice(0, -1);
    }
    return `${truncated}…`;
  }

  drawExerciseGrid(ctx, exercises, options) {
    const { x, y, width } = options;
    ctx.save();
    ctx.font = "18px Inter, sans-serif";

    if (!exercises.length) {
      ctx.fillStyle = "#6b7280";
      ctx.fillText("No exercises logged yet", x, y + 20);
      ctx.restore();
      return;
    }

    const colWidth = (width - 24) / 2;
    const rowHeight = 82;

    exercises.forEach((exercise, index) => {
      const col = index % 2;
      const row = Math.floor(index / 2);
      const cardX = x + col * (colWidth + 24);
      const cardY = y + row * rowHeight;

      ctx.fillStyle = "rgba(255,255,255,0.04)";
      this.drawRoundedRect(ctx, cardX, cardY, colWidth, rowHeight - 16, 14);

      ctx.fillStyle = "#f8fafc";
      ctx.font = "20px Inter, sans-serif";
      this.drawTruncatedText(
        ctx,
        exercise.name,
        cardX + 14,
        cardY + 30,
        colWidth - 28,
      );

      ctx.font = "14px Inter, sans-serif";
      ctx.fillStyle = "#cbd5e1";
      ctx.fillText(exercise.muscleGroup || "", cardX + 14, cardY + 52);

      ctx.fillStyle = "#e5e7eb";
      const meta = `${exercise.sets || 0} sets • ${
        exercise.reps || 0
      } reps • ${(exercise.volume || 0).toFixed(1)} kg-reps`;
      this.drawTruncatedText(ctx, meta, cardX + 14, cardY + 72, colWidth - 28);
    });

    ctx.restore();
  }

  // ============================================
  // Insights and Visualizations
  // ============================================

  refreshInsights() {
    this.renderWorkoutList();
    if (this.currentWorkout) {
      this.renderExerciseList();
      this.updateSessionChecklist(this.currentWorkout);
    }
    this.renderActivityOverview();
    this.renderWorkoutOverview();
    this.renderCoachPerformanceCharts();
    if (this.currentWorkout) {
      this.renderWorkoutInsights(this.currentWorkout);
    }
    if (this.currentExercise) {
      this.renderExerciseInsights(this.currentExercise);
    }
  }

  renderActivityOverview() {
    const days = 14;
    const dailyCounts = this.getDailyExerciseCounts(days);
    const total = dailyCounts.reduce((sum, day) => sum + day.value, 0);

    const trendText = this.describeTrend(
      dailyCounts.slice(-7),
      dailyCounts.slice(0, dailyCounts.length - 7),
    );

    const totalEl = document.getElementById("activityTotal");
    const trendEl = document.getElementById("activityTrend");

    if (!totalEl || !trendEl) return;

    totalEl.textContent = `${total} sets`;
    trendEl.textContent = trendText;

    this.renderMiniBarChart(
      "activityChart",
      dailyCounts.map((day) => ({
        label: day.label,
        tick: day.tick,
        value: day.value,
      })),
    );
  }

  renderCoachPerformanceCharts() {
    const chart7 = document.getElementById("coachSetsChart7");
    const chart28 = document.getElementById("coachSetsChart28");

    if (!chart7 || !chart28) return;

    const entries7 = this.getSetCountsByExercise(7);
    const entries28 = this.getSetCountsByExercise(28);

    const total7 = entries7.reduce((sum, entry) => sum + entry.value, 0);
    const total28 = entries28.reduce((sum, entry) => sum + entry.value, 0);

    const total7El = document.getElementById("coachSetsTotal7");
    const total28El = document.getElementById("coachSetsTotal28");
    const trend7El = document.getElementById("coachSetsTrend7");
    const trend28El = document.getElementById("coachSetsTrend28");

    if (total7El) {
      total7El.textContent = `${total7} sets`;
    }
    if (total28El) {
      total28El.textContent = `${total28} sets`;
    }

    if (trend7El) {
      trend7El.textContent = entries7.length
        ? `Across ${entries7.length} exercise${entries7.length === 1 ? "" : "s"}`
        : "No sets logged in the last 7 days";
    }

    if (trend28El) {
      trend28El.textContent = entries28.length
        ? `Across ${entries28.length} exercise${
            entries28.length === 1 ? "" : "s"
          }`
        : "No sets logged in the last 28 days";
    }

    this.renderRankedBars("coachSetsChart7", entries7);
    this.renderRankedBars("coachSetsChart28", entries28);
  }

  renderWorkoutOverview() {
    const days = 14;
    const dailyCounts = this.getOverallWorkoutCounts(days);
    const total = dailyCounts.reduce((sum, day) => sum + day.value, 0);
    const trendText = this.describeTrend(
      dailyCounts.slice(-7),
      dailyCounts.slice(0, dailyCounts.length - 7),
    );

    const frequency = document.getElementById("workoutFrequency");
    const trend = document.getElementById("workoutTrend");

    if (!frequency || !trend) return;

    frequency.textContent = `${total} workouts`;
    trend.textContent = trendText;

    this.renderMiniBarChart(
      "workoutChart",
      dailyCounts.map((day) => ({
        label: day.label,
        tick: day.tick,
        value: day.value,
        date: day.date,
      })),
      (entry) => {
        if (entry.date) {
          this.openHistoryForDate(entry.date);
        }
      },
    );
  }

  renderWorkoutInsights(workout) {
    const days = 14;
    const historySource =
      this.workoutHistory.filter((s) => s.workoutId === workout.id).length > 0
        ? this.workoutHistory
        : this.sessions;

    const history = historySource.filter((s) => s.workoutId === workout.id);
    const lastSession =
      history.length > 0
        ? history.slice().sort((a, b) => new Date(b.date) - new Date(a.date))[0]
        : null;
    const recencyEl = document.getElementById("workoutRecency");
    const trendEl = document.getElementById("currentWorkoutTrend");

    if (!recencyEl || !trendEl) return;

    if (!lastSession) {
      recencyEl.textContent = "Not logged yet";
      trendEl.textContent = "Log a workout to see momentum";
      this.renderMiniBarChart("currentWorkoutChart", []);
      return;
    }

    const dailyCounts = this.getWorkoutDailyCounts(workout.id, days);
    const total = dailyCounts.reduce((sum, day) => sum + day.value, 0);
    recencyEl.textContent = `${total} in ${days} days`;

    trendEl.textContent = this.describeTrend(
      dailyCounts.slice(-7),
      dailyCounts.slice(0, dailyCounts.length - 7),
    );

    this.renderMiniBarChart(
      "currentWorkoutChart",
      dailyCounts.map((day) => ({
        label: day.label,
        tick: day.tick,
        value: day.value,
      })),
    );
  }

  renderExerciseInsights(exercise) {
    const history = this.getSessionHistory(exercise.name);
    const recencyEl = document.getElementById("exerciseRecency");
    const lastPerformedEl = document.getElementById("exerciseLastPerformed");
    const countEl = document.getElementById("exerciseSessionCount");
    const bestEl = document.getElementById("exerciseAverage");
    const trendEl = document.getElementById("exerciseTrend");
    const linkEl = document.getElementById("exerciseInsightsLink");

    if (!recencyEl) return;

    if (linkEl) {
      // Same key workout-data.js uses for an exercise.
      linkEl.href = `insights.html#exercises/${encodeURIComponent(
        ExerciseNames.key(exercise.name),
      )}`;
      linkEl.classList.toggle("hidden", history.length === 0);
    }

    if (history.length === 0) {
      recencyEl.textContent = "Not logged yet";
      lastPerformedEl.textContent = "—";
      countEl.textContent = "0 sessions";
      bestEl.textContent = "—";
      trendEl.textContent = "Log your first sets to see trends";
      this.renderMiniBarChart("exerciseChart", []);
      return;
    }

    // Weighted lifts are judged on the heaviest set, bodyweight moves on the
    // most reps in a set (volume is always zero for those).
    const weighted = history.some((session) =>
      session.sets.some((set) => (set.weight_kg || 0) > 0),
    );
    const rank = (set) =>
      weighted ? [set.weight_kg || 0, set.reps || 0] : [set.reps || 0, 0];
    const bestSet = (session) =>
      session.sets.reduce((best, set) => {
        const [a, b] = [rank(set), rank(best)];
        return a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]) ? set : best;
      });
    const bestValue = (session) => rank(bestSet(session))[0];

    const last = history[0];
    const lastDate = new Date(last.date);
    const top = bestSet(
      history.reduce((best, session) =>
        bestValue(session) >= bestValue(best) ? session : best,
      ),
    );

    recencyEl.textContent = this.formatRelativeDay(last.date);
    lastPerformedEl.textContent = this.formatDayDate(lastDate);
    countEl.textContent = `${history.length} session${
      history.length === 1 ? "" : "s"
    }`;
    bestEl.textContent = weighted
      ? `${top.weight_kg} kg × ${top.reps}`
      : `${top.reps} reps`;

    const recent = history.slice(0, 10).reverse();
    const dayMonth = (session) =>
      new Date(session.date).toLocaleDateString(undefined, {
        day: "numeric",
        month: "short",
      });
    this.renderMiniBarChart(
      "exerciseChart",
      recent.map((session, index) => ({
        label: this.formatDayDate(new Date(session.date)),
        tick:
          index === 0 || index === recent.length - 1 ? dayMonth(session) : "",
        value: bestValue(session),
      })),
      null,
      { showValues: true },
    );
    trendEl.textContent =
      recent.length === 1
        ? `Best set last session (${weighted ? "kg" : "reps"})`
        : `Best set in each of the last ${recent.length} sessions (${
            weighted ? "kg" : "reps"
          })`;
  }

  // Entries: { label, value, tick? }. `tick` is short text under the bar
  // (pass "" to leave a gap); `showValues` prints each value above its bar.
  renderMiniBarChart(
    containerId,
    data,
    onBarClick = null,
    { showValues = false } = {},
  ) {
    const container = document.getElementById(containerId);
    if (!container) return;

    container.innerHTML = "";
    const labelled =
      showValues || (data || []).some((entry) => entry.tick !== undefined);
    container.classList.toggle("mini-bar-chart-labelled", labelled);

    if (!data || data.length === 0) {
      container.classList.remove("mini-bar-chart-labelled");
      const empty = document.createElement("p");
      empty.className = "chart-caption";
      empty.textContent = "No data yet";
      container.appendChild(empty);
      return;
    }

    const maxValue = Math.max(...data.map((d) => d.value), 1);

    data.forEach((entry) => {
      const height = (entry.value / maxValue) * 100;
      const bar = document.createElement("div");
      bar.className = "mini-bar";
      bar.style.height = `${height}%`;
      bar.setAttribute("data-label", entry.label);
      bar.title = `${entry.label}: ${entry.value}`;

      if (onBarClick) {
        bar.classList.add("mini-bar-clickable");
        bar.tabIndex = 0;
        bar.addEventListener("click", () => onBarClick(entry));
        bar.addEventListener("keypress", (e) => {
          if (e.key === "Enter") onBarClick(entry);
        });
      }

      if (!labelled) {
        container.appendChild(bar);
        return;
      }

      const column = document.createElement("div");
      column.className = "mini-bar-col";
      const track = document.createElement("div");
      track.className = "mini-bar-track";
      if (showValues && entry.value > 0) {
        const value = document.createElement("span");
        value.className = "mini-bar-value";
        value.textContent = entry.value;
        value.style.bottom = `${height}%`;
        track.appendChild(value);
      }
      track.appendChild(bar);
      const tick = document.createElement("span");
      tick.className = "mini-bar-tick";
      tick.textContent = entry.tick || "";
      // Dates are wider than a bar; CSS lets those run inwards at the ends.
      if (tick.textContent.length > 2) tick.classList.add("is-wide");
      column.append(track, tick);
      container.appendChild(column);
    });
  }

  // Horizontal bars for a ranked list, e.g. sets per exercise.
  renderRankedBars(containerId, entries, limit = 8) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.innerHTML = "";

    const caption = (text) => {
      const p = document.createElement("p");
      p.className = "chart-caption";
      p.textContent = text;
      container.appendChild(p);
    };
    if (!entries || entries.length === 0) {
      caption("No data yet");
      return;
    }

    const maxValue = Math.max(...entries.map((entry) => entry.value), 1);
    entries.slice(0, limit).forEach((entry) => {
      const row = document.createElement("div");
      row.className = "ranked-bar-row";
      const name = document.createElement("span");
      name.className = "ranked-bar-name";
      name.textContent = entry.label;
      const value = document.createElement("span");
      value.className = "ranked-bar-value";
      value.textContent = entry.value;
      const track = document.createElement("span");
      track.className = "ranked-bar-track";
      const fill = document.createElement("span");
      fill.className = "ranked-bar-fill";
      fill.style.width = `${(entry.value / maxValue) * 100}%`;
      track.appendChild(fill);
      row.append(name, value, track);
      container.appendChild(row);
    });
    if (entries.length > limit) {
      const rest = entries.length - limit;
      caption(`and ${rest} more exercise${rest === 1 ? "" : "s"}`);
    }
  }

  getDailyExerciseCounts(days = 14) {
    const today = new Date();
    const counts = new Map();

    this.sessions.forEach((session) => {
      const key = session.date.split("T")[0];
      const setsLogged = (session.sets || []).length;
      counts.set(key, (counts.get(key) || 0) + setsLogged);
    });

    const results = [];
    for (let i = days - 1; i >= 0; i--) {
      const date = new Date(today);
      date.setDate(today.getDate() - i);
      const key = date.toISOString().split("T")[0];
      results.push({
        label: this.formatDayDate(date),
        tick: date.toLocaleDateString(undefined, { weekday: "narrow" }),
        value: counts.get(key) || 0,
      });
    }

    return results;
  }

  getSetCountsByExercise(days = 7) {
    const today = new Date();
    const startDate = new Date(today);
    startDate.setDate(today.getDate() - (days - 1));
    startDate.setHours(0, 0, 0, 0);

    const counts = new Map();

    this.sessions.forEach((session) => {
      const sessionDate = new Date(session.date);
      if (Number.isNaN(sessionDate.getTime()) || sessionDate < startDate) {
        return;
      }

      const exerciseName = session.exerciseName || "Unknown exercise";
      const setCount = (session.sets || []).length;
      if (!setCount) return;

      counts.set(exerciseName, (counts.get(exerciseName) || 0) + setCount);
    });

    return Array.from(counts.entries())
      .map(([label, value]) => ({ label, value }))
      .sort((a, b) => b.value - a.value);
  }

  getWorkoutDailyCounts(workoutId, days = 14) {
    const today = new Date();
    const counts = new Map();

    this.sessions
      .filter((s) => s.workoutId === workoutId)
      .forEach((session) => {
        const key = (session.date || "").split("T")[0];
        counts.set(key, (counts.get(key) || 0) + 1);
      });

    this.workoutHistory
      .filter((s) => s.workoutId === workoutId)
      .forEach((entry) => {
        const key = (entry.date || "").split("T")[0];
        counts.set(key, Math.max(1, counts.get(key) || 0));
      });

    const results = [];
    for (let i = days - 1; i >= 0; i--) {
      const date = new Date(today);
      date.setDate(today.getDate() - i);
      const key = date.toISOString().split("T")[0];
      results.push({
        label: this.formatDayDate(date),
        tick: date.toLocaleDateString(undefined, { weekday: "narrow" }),
        value: counts.get(key) || 0,
        date: key,
      });
    }
    return results;
  }

  getOverallWorkoutCounts(days = 14) {
    const today = new Date();
    const counts = new Map();

    const allEntries = [...this.sessions, ...this.workoutHistory];

    allEntries.forEach((session) => {
      const key = (session.date || "").split("T")[0];
      if (!counts.has(key)) {
        counts.set(key, new Set());
      }
      counts.get(key).add(session.workoutId || session.workoutName);
    });

    const results = [];
    for (let i = days - 1; i >= 0; i--) {
      const date = new Date(today);
      date.setDate(today.getDate() - i);
      const key = date.toISOString().split("T")[0];
      const set = counts.get(key);
      results.push({
        label: this.formatDayDate(date),
        tick: date.toLocaleDateString(undefined, { weekday: "narrow" }),
        value: set ? set.size : 0,
        date: key,
      });
    }
    return results;
  }

  describeTrend(recentSlice, previousSlice) {
    const recentTotal = recentSlice.reduce((sum, day) => sum + day.value, 0);
    const previousTotal = previousSlice.reduce(
      (sum, day) => sum + day.value,
      0,
    );

    if (recentTotal === 0 && previousTotal === 0) {
      return "No activity yet";
    }

    if (previousTotal === 0) {
      return "Great start. Keep going.";
    }

    const delta = recentTotal - previousTotal;
    const pct = Math.round((delta / previousTotal) * 100);

    if (delta > 0) {
      return `Up ${pct}% vs last period`;
    }

    if (delta < 0) {
      return `Down ${Math.abs(pct)}% vs last period`;
    }

    return "Holding steady";
  }

  getVolumeByMuscle(exercises = []) {
    const totals = new Map();

    exercises.forEach((exercise) => {
      const key = exercise.muscleGroup || "Full body";
      totals.set(key, (totals.get(key) || 0) + (exercise.volume || 0));
    });

    return Array.from(totals.entries())
      .map(([muscle, volume]) => ({ muscle, volume, value: volume }))
      .sort((a, b) => b.volume - a.volume);
  }

  getRepsByMuscle(exercises = []) {
    const totals = new Map();

    exercises.forEach((exercise) => {
      const key = exercise.muscleGroup || "Full body";
      totals.set(key, (totals.get(key) || 0) + (exercise.reps || 0));
    });

    return Array.from(totals.entries())
      .map(([muscle, reps]) => ({ muscle, reps, value: reps }))
      .sort((a, b) => b.reps - a.reps);
  }

  renderMuscleChart(
    container,
    legendEl,
    breakdown,
    unitLabel,
    emptyMessage = "Log sets to see the muscle breakdown.",
  ) {
    if (!container) return;

    container.innerHTML = "";
    if (legendEl) legendEl.textContent = "";

    if (!breakdown.length || breakdown.every((item) => !item.value)) {
      container.innerHTML = `<p class="chart-caption">${emptyMessage}</p>`;
      return;
    }

    const maxValue = Math.max(...breakdown.map((v) => v.value), 1);
    const totalValue = breakdown.reduce((sum, item) => sum + item.value, 0);

    breakdown.forEach((item, index) => {
      const bar = document.createElement("div");
      bar.className = "volume-bar-item";
      const gradient = `linear-gradient(120deg, hsl(${
        200 + index * 18
      }, 82%, 72%), hsl(${280 + index * 16}, 88%, 74%))`;
      const pct =
        totalValue > 0 ? Math.round((item.value / totalValue) * 100) : 0;

      const formattedValue =
        unitLabel === "reps" ? Math.round(item.value) : item.value.toFixed(1);

      const barRow = document.createElement("div");
      barRow.className = "volume-bar-row";

      const barInfo = document.createElement("div");
      barInfo.className = "volume-bar-info";

      const swatch = document.createElement("span");
      swatch.className = "volume-swatch";
      swatch.style.background = gradient;

      const infoDiv = document.createElement("div");
      const nameP = document.createElement("p");
      nameP.className = "volume-bar-name";
      nameP.textContent = item.muscle;
      const subP = document.createElement("p");
      subP.className = "volume-bar-sub";
      subP.textContent = `${formattedValue} ${unitLabel}`;
      infoDiv.appendChild(nameP);
      infoDiv.appendChild(subP);

      barInfo.appendChild(swatch);
      barInfo.appendChild(infoDiv);

      const valueSpan = document.createElement("span");
      valueSpan.className = "volume-bar-value";
      valueSpan.textContent = `${pct}%`;

      barRow.appendChild(barInfo);
      barRow.appendChild(valueSpan);

      const track = document.createElement("div");
      track.className = "volume-bar-track";
      const fill = document.createElement("div");
      fill.className = "volume-bar-fill";
      fill.style.width = `${(item.value / maxValue) * 100}%`;
      fill.style.background = gradient;
      track.appendChild(fill);

      bar.appendChild(barRow);
      bar.appendChild(track);

      container.appendChild(bar);
    });

    if (legendEl && breakdown.length > 0) {
      const top = breakdown[0];
      const share =
        totalValue > 0 ? Math.round((top.value / totalValue) * 100) : 0;
      legendEl.textContent = `${top.muscle} carried the day (${share}% of ${unitLabel})`;
    }
  }

  formatRelativeDay(dateString, referenceDate = new Date()) {
    if (!dateString) return "Unknown";
    const target = new Date(dateString);
    const reference = new Date(referenceDate);
    const diffDays = Math.round(
      (reference.getTime() - target.getTime()) / (1000 * 60 * 60 * 24),
    );

    if (diffDays <= 0) return "Earlier today";
    if (diffDays === 1) return "Yesterday";
    if (diffDays < 7) return `${diffDays} days ago`;

    const diffWeeks = Math.round(diffDays / 7);
    if (diffWeeks < 4) {
      return `${diffWeeks} week${diffWeeks === 1 ? "" : "s"} ago`;
    }

    return this.formatDate(target);
  }

  getRandomQuote() {
    if (!this.quotes.length) return null;
    const index = Math.floor(Math.random() * this.quotes.length);
    return this.quotes[index];
  }

  // ============================================
  // Onboarding
  // ============================================

  setupOnboarding() {
    this.onboardingSteps = [
      {
        title: "Welcome to Workout Tracker",
        body: "Track workouts, log sets, and keep your routine consistent. Let's take a 30-second tour.",
        viewId: "workoutListView",
      },
      {
        title: "Pick a workout",
        body: "Start on the home screen, tap a workout, and you'll see the exercises inside. Add your own anytime via Manage.",
        viewId: "workoutListView",
        focusSelector: "#workoutList .workout-card",
        prepare: () => {
          this.showView("workoutListView");
        },
      },
      {
        title: "Log sets with ease",
        body: "Open an exercise to see your last session, add sets with reps and weight, and save to build history.",
        viewId: "exerciseDetailView",
        focusId: "sessionForm",
        prepare: () => {
          this.openFirstExerciseDetailForOnboarding();
        },
      },
      {
        title: "Click 'Manage' to add and edit exercises and workouts",
        body: "Use the Manage menu to create workouts, tweak exercises, and keep your library organized.",
        viewId: "workoutListView",
        focusId: "manageBtn",
        prepare: () => {
          this.showView("workoutListView");
        },
      },
    ];

    this.renderOnboardingDots();

    const seenTour = localStorage.getItem("onboardingSeen");
    if (!seenTour) {
      this.onboardingStep = 0;
      this.showOnboarding();
    } else {
      this.hideOnboarding();
    }
  }

  showOnboarding() {
    const overlay = document.getElementById("onboardingOverlay");
    if (!overlay) return;
    overlay.classList.remove("hidden");
    this.syncOnboardingContent();
  }

  hideOnboarding() {
    const overlay = document.getElementById("onboardingOverlay");
    if (!overlay) return;
    overlay.classList.add("hidden");
  }

  syncOnboardingContent() {
    const step = this.onboardingSteps[this.onboardingStep];
    const titleEl = document.getElementById("onboardingTitle");
    const bodyEl = document.getElementById("onboardingBody");
    const backBtn = document.getElementById("onboardingBack");
    const nextBtn = document.getElementById("onboardingNext");

    if (!step || !titleEl || !bodyEl || !backBtn || !nextBtn) return;

    titleEl.textContent = step.title;
    bodyEl.textContent = step.body;

    backBtn.disabled = this.onboardingStep === 0;
    nextBtn.textContent =
      this.onboardingStep === this.onboardingSteps.length - 1
        ? "Finish"
        : "Next";

    document.querySelectorAll(".onboarding-dot").forEach((dot) => {
      dot.classList.toggle(
        "active",
        parseInt(dot.dataset.step) === this.onboardingStep,
      );
    });

    this.applyOnboardingStepContext(step);
  }

  advanceOnboarding() {
    if (this.onboardingStep < this.onboardingSteps.length - 1) {
      this.onboardingStep += 1;
      this.syncOnboardingContent();
      return;
    }
    this.dismissOnboarding();
  }

  rewindOnboarding() {
    if (this.onboardingStep === 0) return;
    this.onboardingStep -= 1;
    this.syncOnboardingContent();
  }

  dismissOnboarding() {
    localStorage.setItem("onboardingSeen", "true");
    this.hideOnboarding();
    if (this.onboardingFocusElement) {
      this.onboardingFocusElement.classList.remove("tour-highlight");
      this.onboardingFocusElement = null;
    }
  }

  renderOnboardingDots() {
    const container = document.querySelector(".onboarding-progress");
    if (!container) return;

    container.innerHTML = "";
    this.onboardingSteps.forEach((_, index) => {
      const dot = document.createElement("span");
      dot.className = "onboarding-dot";
      dot.dataset.step = index;
      container.appendChild(dot);
    });
  }

  openFirstWorkoutForOnboarding() {
    const workout = this.workouts[0];
    if (!workout) return null;

    this.currentWorkout = workout;
    this.showExerciseList(workout);
    return workout;
  }

  openFirstExerciseDetailForOnboarding() {
    const workout = this.openFirstWorkoutForOnboarding();
    if (!workout || !workout.exercises?.length) return null;

    const exercise = workout.exercises[0];
    this.showExerciseDetail(exercise);
    return exercise;
  }

  applyOnboardingStepContext(step) {
    if (!step) return;

    if (typeof step.prepare === "function") {
      step.prepare();
    } else if (step.viewId) {
      if (step.viewId === "exerciseListView") {
        const workout = this.currentWorkout || this.workouts[0];
        if (workout) {
          this.showExerciseList(workout);
        }
      } else {
        this.showView(step.viewId);
      }
    }

    if (this.onboardingFocusElement) {
      this.onboardingFocusElement.classList.remove("tour-highlight");
    }

    const target =
      (step.focusId && document.getElementById(step.focusId)) ||
      (step.focusSelector && document.querySelector(step.focusSelector));

    if (target) {
      target.classList.add("tour-highlight");
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      this.onboardingFocusElement = target;
      return;
    }

    this.onboardingFocusElement = null;
  }

  // ============================================
  // Management View
  // ============================================

  showManagementView() {
    document.getElementById("managementView").classList.remove("hidden");
    document.body.style.overflow = "hidden"; // prevent background scrolling
    this.renderExerciseLibrary();
    this.renderWorkoutManager();
    this.renderExerciseSelector();
    this.updateCoachSummaryOutput();
  }

  hideManagementView() {
    document.getElementById("managementView").classList.add("hidden");
    document.body.style.overflow = ""; // restore scrolling
  }

  switchManagementTab(tabName) {
    const managementView = document.getElementById("managementView");
    if (!managementView) return;

    // Update tab buttons
    managementView.querySelectorAll(".management-tab").forEach((tab) => {
      tab.classList.remove("active");
      if (tab.dataset.tab === tabName) {
        tab.classList.add("active");
      }
    });

    // Update tab content
    managementView
      .querySelectorAll(".management-tab-content")
      .forEach((content) => {
        content.classList.remove("active");
      });

    if (tabName === "exercises") {
      document.getElementById("exercisesTab").classList.add("active");
    } else if (tabName === "workouts") {
      document.getElementById("workoutsTab").classList.add("active");
      this.renderExerciseSelector();
      this.renderCollectionsManager();
    } else if (tabName === "coach") {
      document.getElementById("coachTab").classList.add("active");
      this.updateCoachSummaryOutput();
    } else if (tabName === "sync") {
      document.getElementById("syncTab").classList.add("active");
      this.renderSyncTabStatus();
      this.renderDriveSyncUI();
      // Refresh remote info quietly when the tab is opened
      if (this.driveAccessToken) {
        this.driveRefreshRemote().then(() => this.renderDriveSyncUI());
      }
    }
  }

  createExercise() {
    const name = document.getElementById("exerciseName").value.trim();
    const muscleGroup = document.getElementById("muscleGroup").value;
    const sets = parseInt(document.getElementById("defaultSets").value) || null;
    const reps = parseInt(document.getElementById("defaultReps").value) || null;
    const weight =
      parseFloat(document.getElementById("defaultWeight").value) || null;
    const formNotes =
      document.getElementById("exerciseFormNotes").value.trim() || null;
    const formVideo =
      document.getElementById("exerciseFormVideo").value.trim() || null;

    if (!name || !muscleGroup) {
      alert("Please fill in required fields");
      return;
    }

    // Check if exercise already exists
    if (
      this.exerciseLibrary.find(
        (e) => e.name.toLowerCase() === name.toLowerCase(),
      )
    ) {
      alert("An exercise with this name already exists");
      return;
    }

    const exercise = {
      name,
      muscle_group: muscleGroup,
      sets,
      reps,
      weight_kg: weight,
      notes: null,
      form_notes: formNotes,
      form_video: formVideo,
    };

    this.exerciseLibrary.push(exercise);
    this.saveExerciseLibrary();

    // Reset form
    document.getElementById("createExerciseForm").reset();
    const section = document.getElementById("createExerciseSection");
    if (section) section.open = false;

    // Refresh library display
    this.renderExerciseLibrary();
    this.renderExerciseSelector();

    this.showSuccessMessage(`Exercise "${name}" created`);
  }

  openEditExercise(exerciseName) {
    const exercise = this.exerciseLibrary.find((e) => e.name === exerciseName);
    if (!exercise) return;

    document.getElementById("editExerciseOriginalName").value = exercise.name;
    document.getElementById("editExerciseName").value = exercise.name;
    document.getElementById("editMuscleGroup").value = exercise.muscle_group;
    document.getElementById("editDefaultSets").value = exercise.sets || "";
    document.getElementById("editDefaultReps").value = exercise.reps || "";
    document.getElementById("editDefaultWeight").value =
      exercise.weight_kg || "";
    document.getElementById("editExerciseFormNotes").value =
      exercise.form_notes || "";
    document.getElementById("editExerciseFormVideo").value =
      exercise.form_video || "";

    document.getElementById("editExerciseModal").classList.remove("hidden");
    document.body.style.overflow = "hidden";
  }

  hideEditExerciseModal() {
    document.getElementById("editExerciseModal").classList.add("hidden");
    document.body.style.overflow = "";
    document.getElementById("editExerciseForm").reset();
  }

  saveExerciseEdit() {
    const originalName = document.getElementById(
      "editExerciseOriginalName",
    ).value;
    const newName = document.getElementById("editExerciseName").value.trim();
    const muscleGroup = document.getElementById("editMuscleGroup").value;
    const sets =
      parseInt(document.getElementById("editDefaultSets").value) || null;
    const reps =
      parseInt(document.getElementById("editDefaultReps").value) || null;
    const weight =
      parseFloat(document.getElementById("editDefaultWeight").value) || null;
    const formNotes =
      document.getElementById("editExerciseFormNotes").value.trim() || null;
    const formVideo =
      document.getElementById("editExerciseFormVideo").value.trim() || null;

    if (!newName || !muscleGroup) {
      alert("Please fill in required fields");
      return;
    }

    const duplicateName = this.exerciseLibrary.some(
      (exercise) =>
        exercise.name.toLowerCase() === newName.toLowerCase() &&
        exercise.name !== originalName,
    );

    if (duplicateName) {
      alert("An exercise with this name already exists");
      return;
    }

    const exercise = this.exerciseLibrary.find((e) => e.name === originalName);
    if (!exercise) return;

    const wasCurrentExercise =
      this.currentExercise && this.currentExercise.name === originalName;

    exercise.name = newName;
    exercise.muscle_group = muscleGroup;
    exercise.sets = sets;
    exercise.reps = reps;
    exercise.weight_kg = weight;
    exercise.form_notes = formNotes;
    exercise.form_video = formVideo;

    this.applyExerciseUpdates(originalName, exercise);

    if (wasCurrentExercise) {
      const updated = this.currentWorkout?.exercises.find(
        (ex) => ex.name === exercise.name,
      );
      this.currentExercise = updated || exercise;
      this.showExerciseDetail(this.currentExercise);
    }

    this.hideEditExerciseModal();
    this.showSuccessMessage(`Exercise "${newName}" updated`);
  }

  updateExerciseInWorkouts(originalName, updatedExercise) {
    this.workouts.forEach((workout) => {
      workout.exercises.forEach((exercise) => {
        if (exercise.name === originalName) {
          exercise.name = updatedExercise.name;
          exercise.muscle_group = updatedExercise.muscle_group;
          exercise.sets = updatedExercise.sets;
          exercise.reps = updatedExercise.reps;
          exercise.weight_kg = updatedExercise.weight_kg;
          exercise.form_notes = updatedExercise.form_notes;
          exercise.form_video = updatedExercise.form_video;
        }
      });
    });
  }

  updateSessionsForExercise(originalName, updatedExercise) {
    this.sessions.forEach((session) => {
      if (session.exerciseName === originalName) {
        session.exerciseName = updatedExercise.name;
        session.muscleGroup = updatedExercise.muscle_group;
      }
    });
  }

  applyExerciseUpdates(originalName, updatedExercise) {
    this.updateExerciseInWorkouts(originalName, updatedExercise);
    this.updateSessionsForExercise(originalName, updatedExercise);

    this.saveExerciseLibrary();
    this.saveWorkouts();
    this.saveSessions();

    this.renderExerciseLibrary();
    this.renderExerciseSelector();
    this.renderWorkoutManager();
    this.renderWorkoutList();
    if (this.currentWorkout) {
      this.renderExerciseList();
    }

    this.refreshInsights();
  }

  deleteExercise(exerciseName) {
    const usedInWorkouts = this.workouts.filter((w) =>
      (w.exercises || []).some((e) => e.name === exerciseName),
    ).length;
    const sessionCount = this.sessions.filter(
      (s) => s.exerciseName === exerciseName,
    ).length;

    const lines = [`Delete "${exerciseName}"?`];
    if (usedInWorkouts > 0) {
      lines.push(
        `It will be removed from ${usedInWorkouts} workout${usedInWorkouts === 1 ? "" : "s"}.`,
      );
    }
    if (sessionCount > 0) {
      lines.push(
        `${sessionCount} logged session${sessionCount === 1 ? "" : "s"} will also be deleted.`,
      );
    }

    if (!confirm(lines.join("\n\n"))) {
      return;
    }

    // Remove from library
    this.exerciseLibrary = this.exerciseLibrary.filter(
      (e) => e.name !== exerciseName,
    );
    this.saveExerciseLibrary();

    // Remove from all workouts
    this.workouts.forEach((workout) => {
      workout.exercises = workout.exercises.filter(
        (e) => e.name !== exerciseName,
      );
    });
    this.saveWorkouts();

    // Remove orphaned sessions
    this.sessions = this.sessions.filter(
      (s) => s.exerciseName !== exerciseName,
    );
    this.saveSessions();

    // Clear current exercise if it was deleted
    if (this.currentExercise?.name === exerciseName) {
      this.currentExercise = null;
    }

    // Refresh displays
    this.renderExerciseLibrary();
    this.renderWorkoutManager();
    this.renderWorkoutList();
    this.refreshInsights();

    this.showSuccessMessage(`Exercise "${exerciseName}" deleted`);
  }

  renderExerciseLibrary() {
    const container = document.getElementById("exerciseLibrary");
    const statsEl = document.getElementById("exerciseLibraryStats");

    if (this.exerciseLibrary.length === 0) {
      if (statsEl) statsEl.textContent = "";
      container.innerHTML = `
        <div class="management-empty">
          <p class="management-empty-title">No exercises yet</p>
          <p class="management-empty-body">Add your first exercise to start building workouts.</p>
          <button type="button" class="btn-primary" id="emptyExerciseCta">+ Add exercise</button>
        </div>`;
      const cta = document.getElementById("emptyExerciseCta");
      if (cta) {
        cta.addEventListener("click", () => {
          const section = document.getElementById("createExerciseSection");
          if (section) section.open = true;
          document.getElementById("exerciseName")?.focus();
        });
      }
      return;
    }

    const usage = this.getExerciseUsageMap();

    const filtered = this.exerciseLibrary.filter((exercise) =>
      this.matchesExerciseLibraryFilters(exercise),
    );

    const sorted = this.sortExerciseLibrary(filtered, usage);

    if (statsEl) {
      const total = this.exerciseLibrary.length;
      const shown = sorted.length;
      statsEl.textContent =
        total === shown
          ? `${total} exercise${total === 1 ? "" : "s"}`
          : `${shown} of ${total}`;
    }

    container.innerHTML = "";

    if (sorted.length === 0) {
      container.innerHTML =
        '<p class="exercise-selector-empty">No exercises match your filters.</p>';
      return;
    }

    const groupByMuscle = this.exerciseLibrarySort === "muscle";

    if (groupByMuscle) {
      const groups = new Map();
      sorted.forEach((exercise) => {
        const key = exercise.muscle_group || "Other";
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(exercise);
      });

      groups.forEach((items, muscle) => {
        const heading = document.createElement("div");
        heading.className = "exercise-library-group-heading";
        heading.textContent = `${muscle} · ${items.length}`;
        container.appendChild(heading);
        items.forEach((exercise) => {
          container.appendChild(this.createExerciseLibraryCard(exercise, usage));
        });
      });
      return;
    }

    sorted.forEach((exercise) => {
      container.appendChild(this.createExerciseLibraryCard(exercise, usage));
    });
  }

  createExerciseLibraryCard(exercise, usageMap) {
    const usage = usageMap.get(exercise.name) || {
      workoutCount: 0,
      sessionCount: 0,
      lastSessionDate: null,
    };

    const item = document.createElement("div");
    item.className = "exercise-library-item";
    item.dataset.muscleGroup = exercise.muscle_group;
    item.dataset.muscleAccent = this.slugifyMuscle(exercise.muscle_group);

    const info = document.createElement("div");
    info.className = "exercise-library-info";

    const name = document.createElement("div");
    name.className = "exercise-library-name";
    name.textContent = exercise.name;
    info.appendChild(name);

    const muscleRow = document.createElement("div");
    muscleRow.className = "exercise-library-muscle";
    const muscleBadge = document.createElement("span");
    muscleBadge.className = "workout-muscle-badge";
    muscleBadge.textContent = exercise.muscle_group || "Unassigned";
    muscleRow.appendChild(muscleBadge);
    info.appendChild(muscleRow);

    const defaults = [];
    if (exercise.sets) defaults.push(`${exercise.sets} sets`);
    if (exercise.reps) defaults.push(`${exercise.reps} reps`);
    if (exercise.weight_kg) defaults.push(`${exercise.weight_kg} kg`);
    if (defaults.length) {
      const chips = document.createElement("div");
      chips.className = "exercise-library-chips";
      defaults.forEach((text) => {
        const chip = document.createElement("span");
        chip.className = "chip";
        chip.textContent = text;
        chips.appendChild(chip);
      });
      info.appendChild(chips);
    }

    const stats = document.createElement("div");
    stats.className = "exercise-library-stats";
    const parts = [];
    parts.push(
      `In ${usage.workoutCount} workout${usage.workoutCount === 1 ? "" : "s"}`,
    );
    if (usage.sessionCount > 0) {
      parts.push(
        `${usage.sessionCount} session${usage.sessionCount === 1 ? "" : "s"}`,
      );
      if (usage.lastSessionDate) {
        parts.push(`Last ${this.formatRelativeDay(usage.lastSessionDate)}`);
      }
    } else {
      parts.push("Never logged");
    }
    stats.textContent = parts.join(" · ");
    info.appendChild(stats);

    const actions = document.createElement("div");
    actions.className = "exercise-library-actions";

    const editBtn = document.createElement("button");
    editBtn.className = "btn-secondary btn-sm";
    editBtn.type = "button";
    editBtn.textContent = "Edit";
    editBtn.addEventListener("click", () => this.openEditExercise(exercise.name));

    const duplicateBtn = document.createElement("button");
    duplicateBtn.className = "btn-secondary btn-sm";
    duplicateBtn.type = "button";
    duplicateBtn.textContent = "Duplicate";
    duplicateBtn.addEventListener("click", () => this.duplicateExercise(exercise));

    const deleteBtn = document.createElement("button");
    deleteBtn.className = "btn-delete";
    deleteBtn.type = "button";
    deleteBtn.textContent = "Delete";
    deleteBtn.addEventListener("click", () => this.deleteExercise(exercise.name));

    actions.appendChild(editBtn);
    actions.appendChild(duplicateBtn);
    actions.appendChild(deleteBtn);

    item.appendChild(info);
    item.appendChild(actions);
    return item;
  }

  getExerciseUsageMap() {
    const map = new Map();

    this.exerciseLibrary.forEach((exercise) => {
      map.set(exercise.name, {
        workoutCount: 0,
        sessionCount: 0,
        lastSessionDate: null,
      });
    });

    this.workouts.forEach((workout) => {
      const seenInWorkout = new Set();
      (workout.exercises || []).forEach((ex) => {
        if (!ex || !ex.name || seenInWorkout.has(ex.name)) return;
        seenInWorkout.add(ex.name);
        const entry = map.get(ex.name);
        if (entry) entry.workoutCount += 1;
      });
    });

    this.sessions.forEach((session) => {
      const entry = map.get(session.exerciseName);
      if (!entry) return;
      entry.sessionCount += 1;
      if (
        !entry.lastSessionDate ||
        new Date(session.date) > new Date(entry.lastSessionDate)
      ) {
        entry.lastSessionDate = session.date;
      }
    });

    return map;
  }

  sortExerciseLibrary(list, usageMap) {
    const sorted = [...list];
    const byName = (a, b) => a.name.localeCompare(b.name);

    switch (this.exerciseLibrarySort) {
      case "muscle":
        sorted.sort((a, b) => {
          const ma = (a.muscle_group || "").toLowerCase();
          const mb = (b.muscle_group || "").toLowerCase();
          if (ma !== mb) return ma.localeCompare(mb);
          return byName(a, b);
        });
        break;
      case "most-used":
        sorted.sort((a, b) => {
          const ua = usageMap.get(a.name) || { workoutCount: 0, sessionCount: 0 };
          const ub = usageMap.get(b.name) || { workoutCount: 0, sessionCount: 0 };
          const scoreA = ua.workoutCount * 10 + ua.sessionCount;
          const scoreB = ub.workoutCount * 10 + ub.sessionCount;
          if (scoreB !== scoreA) return scoreB - scoreA;
          return byName(a, b);
        });
        break;
      case "recent":
        sorted.sort((a, b) => {
          const ua = usageMap.get(a.name)?.lastSessionDate || null;
          const ub = usageMap.get(b.name)?.lastSessionDate || null;
          if (ua && ub) return new Date(ub) - new Date(ua);
          if (ua) return -1;
          if (ub) return 1;
          return byName(a, b);
        });
        break;
      case "alpha":
      default:
        sorted.sort(byName);
    }

    return sorted;
  }

  slugifyMuscle(muscleGroup) {
    if (!muscleGroup) return "other";
    return muscleGroup
      .toLowerCase()
      .split(/[·,/&\s]+/)[0]
      .replace(/[^a-z0-9]/g, "") || "other";
  }

  duplicateExercise(exercise) {
    const base = `${exercise.name} (Copy)`;
    let candidate = base;
    let i = 2;
    while (
      this.exerciseLibrary.some(
        (e) => e.name.toLowerCase() === candidate.toLowerCase(),
      )
    ) {
      candidate = `${base} ${i++}`;
    }

    const copy = { ...exercise, name: candidate };
    this.exerciseLibrary.push(copy);
    this.saveExerciseLibrary();
    this.renderExerciseLibrary();
    this.renderExerciseSelector();
    this.showSuccessMessage(`Exercise duplicated as "${candidate}"`);
  }

  matchesExerciseLibraryFilters(exercise) {
    const search = this.exerciseLibraryFilters.search;
    const muscles = this.exerciseLibraryFilters.muscles;

    const matchesSearch =
      !search || exercise.name.toLowerCase().includes(search);

    const matchesMuscle =
      muscles.size === 0 || muscles.has(exercise.muscle_group);

    return matchesSearch && matchesMuscle;
  }

  renderExerciseSelector() {
    const container = document.getElementById("exerciseSelector");

    if (this.exerciseLibrary.length === 0) {
      container.innerHTML =
        '<p class="exercise-selector-empty">No exercises available. Create some in the Exercises tab first.</p>';
      return;
    }

    container.innerHTML = "";

    // Sort alphabetically
    const sorted = [...this.exerciseLibrary].sort((a, b) =>
      a.name.localeCompare(b.name),
    );

    sorted.forEach((exercise) => {
      const item = document.createElement("div");
      item.className = "exercise-selector-item";
      item.dataset.muscleGroup = exercise.muscle_group;

      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.id = `select-${exercise.name}`;
      checkbox.value = exercise.name;

      const label = document.createElement("label");
      label.htmlFor = `select-${exercise.name}`;
      label.textContent = `${exercise.name} (${exercise.muscle_group})`;

      item.appendChild(checkbox);
      item.appendChild(label);
      container.appendChild(item);
    });
  }

  createWorkout() {
    const name = document.getElementById("workoutName").value.trim();
    const notes = document.getElementById("workoutNotes").value.trim() || null;
    const selectedCheckboxes = document.querySelectorAll(
      '#exerciseSelector input[type="checkbox"]:checked',
    );

    if (!name) {
      alert("Please enter a workout name");
      return;
    }

    if (selectedCheckboxes.length === 0) {
      alert("Please select at least one exercise");
      return;
    }

    const exerciseNames = Array.from(selectedCheckboxes).map((cb) => cb.value);
    const exercises = exerciseNames
      .map((name) => this.exerciseLibrary.find((e) => e.name === name))
      .filter(Boolean)
      .map((exercise) => ({ ...exercise }));

    const workout = {
      id: Date.now(),
      name,
      notes,
      date: null,
      exercises,
      favorite: false,
    };

    this.workouts.push(workout);
    this.saveWorkouts();

    // Reset form
    document.getElementById("createWorkoutForm").reset();
    selectedCheckboxes.forEach((cb) => (cb.checked = false));
    const section = document.getElementById("createWorkoutSection");
    if (section) section.open = false;

    // Refresh displays
    this.renderWorkoutManager();
    this.renderWorkoutList();
    this.renderCollectionsManager();
    this.renderCollectionFilterBar();

    this.showSuccessMessage(
      `Workout "${name}" created with ${exercises.length} exercises`,
    );
  }

  deleteWorkout(workoutId) {
    const workout = this.workouts.find((w) => w.id === workoutId);
    if (!workout) return;

    if (!confirm(`Delete workout "${workout.name}"?`)) {
      return;
    }

    this.workouts = this.workouts.filter((w) => w.id !== workoutId);
    this.saveWorkouts();

    // Prune this workout from any collections.
    let pruned = false;
    this.collections.forEach((collection) => {
      const before = collection.workoutIds.length;
      collection.workoutIds = collection.workoutIds.filter(
        (id) => id !== workoutId,
      );
      if (collection.workoutIds.length !== before) pruned = true;
    });
    if (pruned) this.saveCollections();

    this.clearPersistedSession(workoutId);

    // Clean up orphaned sessions and history
    this.sessions = this.sessions.filter((s) => s.workoutId !== workoutId);
    this.saveSessions();
    this.workoutHistory = this.workoutHistory.filter(
      (h) => h.workoutId !== workoutId,
    );
    this.saveWorkoutHistory();

    // Reset current workout if it was deleted
    if (this.currentWorkout?.id === workoutId) {
      this.currentWorkout = null;
      this.currentExercise = null;
    }

    this.renderWorkoutManager();
    this.renderWorkoutList();
    this.renderCollectionFilterBar();
    this.renderCollectionsManager();
    this.refreshInsights();

    this.showSuccessMessage(`Workout "${workout.name}" deleted`);
  }

  editWorkout(workoutId) {
    const workout = this.workouts.find((w) => w.id === workoutId);
    if (!workout) return;

    // Populate the edit form
    document.getElementById("editWorkoutId").value = workout.id;
    document.getElementById("editWorkoutName").value = workout.name;
    document.getElementById("editWorkoutNotes").value = workout.notes || "";

    // Render exercise selector with current exercises checked
    // Guard against missing exercise lists so the modal still renders
    // even if imported data is incomplete.
    this.renderEditExerciseSelector(workout.exercises || []);

    // Show the edit modal
    document.getElementById("editWorkoutModal").classList.remove("hidden");
    document.body.style.overflow = "hidden";
  }

  hideEditWorkoutModal() {
    document.getElementById("editWorkoutModal").classList.add("hidden");
    document.body.style.overflow = "";
    document.getElementById("editWorkoutForm").reset();
  }

  renderEditExerciseSelector(currentExercises = []) {
    const container = document.getElementById("editExerciseSelector");

    if (this.exerciseLibrary.length === 0) {
      container.innerHTML =
        '<p class="exercise-selector-empty">No exercises available.</p>';
      return;
    }

    container.innerHTML = "";

    // Create a set of current exercise names for quick lookup
    const currentExerciseNames = new Set(currentExercises.map((e) => e.name));

    // Sort alphabetically
    const sorted = [...this.exerciseLibrary].sort((a, b) =>
      a.name.localeCompare(b.name),
    );

    sorted.forEach((exercise) => {
      const item = document.createElement("div");
      item.className = "exercise-selector-item";
      item.dataset.muscleGroup = exercise.muscle_group;

      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.id = `edit-select-${exercise.name}`;
      checkbox.value = exercise.name;
      checkbox.checked = currentExerciseNames.has(exercise.name);

      // Add event listener to update selected list
      checkbox.addEventListener("change", () => {
        this.updateEditSelectedExercises();
      });

      const label = document.createElement("label");
      label.htmlFor = `edit-select-${exercise.name}`;
      label.textContent = `${exercise.name} (${exercise.muscle_group})`;

      item.appendChild(checkbox);
      item.appendChild(label);
      container.appendChild(item);
    });

    // Add selected exercises display with drag-and-drop reordering
    this.renderSelectedExercisesForEdit(currentExercises);
  }

  updateEditSelectedExercises() {
    // Get all checked exercises in their current order
    const checkboxes = document.querySelectorAll(
      '#editExerciseSelector input[type="checkbox"]:checked',
    );
    const selectedNames = Array.from(checkboxes).map((cb) => cb.value);
    const selectedContainer = document.getElementById("editSelectedExercises");

    // Preserve the user's existing order and only append new selections
    if (selectedContainer) {
      const currentOrder = Array.from(
        selectedContainer.querySelectorAll(".selected-exercise-item"),
      ).map((item) => item.dataset.exerciseName);

      const selectedSet = new Set(selectedNames);
      const preservedOrder = currentOrder.filter((name) =>
        selectedSet.has(name),
      );

      const newSelections = selectedNames.filter(
        (name) => !currentOrder.includes(name),
      );

      const orderedNames = [...preservedOrder, ...newSelections];

      const exercises = orderedNames
        .map((name) => {
          return this.exerciseLibrary.find((e) => e.name === name);
        })
        .filter((e) => e); // Remove any not found

      this.renderSelectedExercisesForEdit(exercises);
      return;
    }

    const exercises = selectedNames
      .map((name) => {
        return this.exerciseLibrary.find((e) => e.name === name);
      })
      .filter((e) => e); // Remove any not found

    this.renderSelectedExercisesForEdit(exercises);
  }

  renderSelectedExercisesForEdit(exercises) {
    // Find or create the selected exercises container
    let selectedContainer = document.getElementById("editSelectedExercises");
    if (!selectedContainer) {
      const form = document
        .getElementById("editExerciseSelector")
        .closest(".form-group");
      selectedContainer = document.createElement("div");
      selectedContainer.id = "editSelectedExercises";
      selectedContainer.className = "selected-exercises-list";
      form.appendChild(selectedContainer);
    }

    if (exercises.length === 0) {
      selectedContainer.innerHTML = "";
      selectedContainer.style.display = "none";
      return;
    }

    selectedContainer.style.display = "block";
    selectedContainer.innerHTML =
      '<h4 class="selected-exercises-title">Selected Exercises (hold and drag to reorder)</h4>';

    exercises.forEach((exercise, index) => {
      const item = document.createElement("div");
      item.className = "selected-exercise-item";
      item.draggable = true;
      item.dataset.exerciseName = exercise.name;
      item.dataset.index = index;

      item.innerHTML = `
        <svg class="drag-handle" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" stroke-linejoin="round" d="M3 7h18M3 12h18M3 17h18" />
        </svg>
      `;
      const nameSpan = document.createElement("span");
      nameSpan.className = "selected-exercise-name";
      nameSpan.textContent = exercise.name;
      const muscleSpan = document.createElement("span");
      muscleSpan.className = "selected-exercise-muscle";
      muscleSpan.textContent = exercise.muscle_group || "";
      item.appendChild(nameSpan);
      item.appendChild(muscleSpan);

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "selected-exercise-remove";
      removeBtn.setAttribute("aria-label", `Remove ${exercise.name}`);
      removeBtn.innerHTML = `
        <svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" stroke-linejoin="round" d="M6 6l12 12M6 18L18 6" />
        </svg>
      `;

      removeBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        const checkbox = document.getElementById(
          `edit-select-${exercise.name}`,
        );
        if (checkbox) {
          checkbox.checked = false;
        }
        this.updateEditSelectedExercises();
      });

      removeBtn.addEventListener("mousedown", (event) => {
        event.stopPropagation();
      });

      item.appendChild(removeBtn);

      // Drag events
      item.addEventListener("dragstart", (e) => {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", index);
        item.classList.add("dragging");
      });

      item.addEventListener("dragend", () => {
        item.classList.remove("dragging");
      });

      item.addEventListener("dragover", (e) => {
        e.preventDefault();
        const draggingItem = selectedContainer.querySelector(".dragging");
        if (draggingItem && draggingItem !== item) {
          const rect = item.getBoundingClientRect();
          const midpoint = rect.top + rect.height / 2;
          if (e.clientY < midpoint) {
            item.parentNode.insertBefore(draggingItem, item);
          } else {
            item.parentNode.insertBefore(draggingItem, item.nextSibling);
          }
        }
      });

      selectedContainer.appendChild(item);
    });
  }

  saveWorkoutEdit() {
    const workoutId = parseInt(document.getElementById("editWorkoutId").value);
    const name = document.getElementById("editWorkoutName").value.trim();
    const notes =
      document.getElementById("editWorkoutNotes").value.trim() || null;

    // Get exercises in the order they appear in the selected list (if it exists)
    const selectedContainer = document.getElementById("editSelectedExercises");
    let exercises;

    if (selectedContainer && selectedContainer.style.display !== "none") {
      // Use the reordered list
      const selectedItems = selectedContainer.querySelectorAll(
        ".selected-exercise-item",
      );
      const exerciseNames = Array.from(selectedItems).map(
        (item) => item.dataset.exerciseName,
      );
      exercises = exerciseNames
        .map((name) => this.exerciseLibrary.find((e) => e.name === name))
        .filter(Boolean)
        .map((exercise) => ({ ...exercise }));
    } else {
      // Fallback to checkboxes
      const selectedCheckboxes = document.querySelectorAll(
        '#editExerciseSelector input[type="checkbox"]:checked',
      );
      const exerciseNames = Array.from(selectedCheckboxes).map(
        (cb) => cb.value,
      );
      exercises = exerciseNames
        .map((name) => this.exerciseLibrary.find((e) => e.name === name))
        .filter(Boolean)
        .map((exercise) => ({ ...exercise }));
    }

    if (!name) {
      alert("Please enter a workout name");
      return;
    }

    if (exercises.length === 0) {
      alert("Please select at least one exercise");
      return;
    }

    // Find and update the workout
    const workoutIndex = this.workouts.findIndex((w) => w.id === workoutId);
    if (workoutIndex === -1) {
      alert("Workout not found");
      return;
    }

    this.workouts[workoutIndex] = {
      ...this.workouts[workoutIndex],
      name,
      notes,
      exercises,
    };

    this.saveWorkouts();

    const updatedWorkout = this.workouts[workoutIndex];

    if (this.currentWorkout && this.currentWorkout.id === workoutId) {
      this.currentWorkout = updatedWorkout;
      this.setCurrentSessionForWorkout(updatedWorkout);

      const workoutNameElement = document.getElementById("currentWorkoutName");
      if (workoutNameElement) {
        workoutNameElement.textContent = updatedWorkout.name;
        workoutNameElement.dataset.workoutId = updatedWorkout.id;
      }

      this.renderWorkoutNotes(updatedWorkout);

      if (
        this.currentExercise &&
        !updatedWorkout.exercises.some(
          (exercise) => exercise.name === this.currentExercise.name,
        )
      ) {
        this.currentExercise = null;
      }

      this.renderExerciseList();
      this.updateSessionChecklist(updatedWorkout);
      this.renderWorkoutInsights(updatedWorkout);
    }

    // Close modal
    this.hideEditWorkoutModal();

    // Refresh displays
    this.renderWorkoutManager();
    this.renderWorkoutList();

    this.showSuccessMessage(`Workout "${name}" updated`);
  }

  renderWorkoutManager() {
    const container = document.getElementById("workoutManager");
    const statsEl = document.getElementById("workoutManagerStats");
    if (!container) return;

    if (this.workouts.length === 0) {
      if (statsEl) statsEl.textContent = "";
      container.innerHTML = `
        <div class="management-empty">
          <p class="management-empty-title">No workouts yet</p>
          <p class="management-empty-body">Group your exercises into a workout so you can launch it in one tap.</p>
          <button type="button" class="btn-primary" id="emptyWorkoutCta">+ Add workout</button>
        </div>`;
      const cta = document.getElementById("emptyWorkoutCta");
      if (cta) {
        cta.addEventListener("click", () => {
          const section = document.getElementById("createWorkoutSection");
          if (section) section.open = true;
          document.getElementById("workoutName")?.focus();
        });
      }
      return;
    }

    const stats = this.getWorkoutStatsMap();
    const sorted = this.sortWorkoutsForManager(stats);

    if (statsEl) {
      const total = this.workouts.length;
      statsEl.textContent = `${total} workout${total === 1 ? "" : "s"}`;
    }

    container.innerHTML = "";

    sorted.forEach((workout) => {
      container.appendChild(this.createWorkoutManagerCard(workout, stats));
    });
  }

  createWorkoutManagerCard(workout, statsMap) {
    const stat = statsMap.get(workout.id) || {
      sessionCount: 0,
      lastDate: null,
    };

    const item = document.createElement("div");
    item.className = "workout-manager-item";
    if (workout.favorite) item.classList.add("is-favorite");

    const header = document.createElement("div");
    header.className = "workout-manager-header";

    const headerMain = document.createElement("div");
    headerMain.className = "workout-manager-heading";

    const name = document.createElement("div");
    name.className = "workout-manager-name";
    name.textContent = workout.name;
    if (workout.favorite) {
      const star = document.createElement("span");
      star.className = "workout-manager-favorite";
      star.setAttribute("aria-label", "Favourite");
      star.textContent = "★";
      name.prepend(star);
    }
    headerMain.appendChild(name);

    const summary = document.createElement("div");
    summary.className = "workout-manager-summary";
    const count = workout.exercises?.length || 0;
    const summaryParts = [`${count} exercise${count === 1 ? "" : "s"}`];
    if (stat.sessionCount > 0) {
      summaryParts.push(
        `${stat.sessionCount} session${stat.sessionCount === 1 ? "" : "s"}`,
      );
    }
    if (stat.lastDate) {
      summaryParts.push(`Last ${this.formatRelativeDay(stat.lastDate)}`);
    } else {
      summaryParts.push("Never run");
    }
    summary.textContent = summaryParts.join(" · ");
    headerMain.appendChild(summary);

    const muscles = this.getWorkoutMuscleGroups(workout);
    if (muscles.length > 0) {
      const badges = document.createElement("div");
      badges.className = "workout-muscle-badges";
      muscles.forEach((muscle) => {
        const badge = document.createElement("span");
        badge.className = "workout-muscle-badge";
        badge.textContent = muscle;
        badges.appendChild(badge);
      });
      headerMain.appendChild(badges);
    }

    // Collection badges in the manager card too.
    const workoutCollections = this.getCollectionsForWorkout(workout.id);
    if (workoutCollections.length > 0) {
      const row = document.createElement("div");
      row.className = "workout-collection-badges workout-collection-badges-manager";
      workoutCollections.forEach((col) => {
        const badge = document.createElement("span");
        badge.className = "workout-collection-badge";
        badge.style.setProperty("--collection-color", col.color);
        badge.textContent = col.name;
        row.appendChild(badge);
      });
      headerMain.appendChild(row);
    }

    header.appendChild(headerMain);

    const actions = document.createElement("div");
    actions.className = "workout-manager-actions";

    const editBtn = document.createElement("button");
    editBtn.className = "btn-secondary btn-sm";
    editBtn.type = "button";
    editBtn.textContent = "Edit";
    editBtn.addEventListener("click", () => this.editWorkout(workout.id));

    const duplicateBtn = document.createElement("button");
    duplicateBtn.className = "btn-secondary btn-sm";
    duplicateBtn.type = "button";
    duplicateBtn.textContent = "Duplicate";
    duplicateBtn.addEventListener("click", () => this.duplicateWorkout(workout));

    const exportBtn = document.createElement("button");
    exportBtn.className = "btn-soft btn-sm";
    exportBtn.type = "button";
    exportBtn.textContent = "Export";
    exportBtn.addEventListener("click", () => this.exportWorkout(workout.id));

    const deleteBtn = document.createElement("button");
    deleteBtn.className = "btn-delete";
    deleteBtn.type = "button";
    deleteBtn.textContent = "Delete";
    deleteBtn.addEventListener("click", () => this.deleteWorkout(workout.id));

    actions.appendChild(editBtn);
    actions.appendChild(duplicateBtn);
    actions.appendChild(exportBtn);
    actions.appendChild(deleteBtn);

    header.appendChild(actions);
    item.appendChild(header);

    if (count > 0) {
      const exList = document.createElement("ul");
      exList.className = "workout-manager-exercises";
      workout.exercises.forEach((exercise) => {
        const li = document.createElement("li");
        li.textContent = `${exercise.name} (${exercise.muscle_group})`;
        exList.appendChild(li);
      });
      item.appendChild(exList);
    }

    return item;
  }

  getWorkoutStatsMap() {
    const map = new Map();
    this.workouts.forEach((workout) => {
      map.set(workout.id, { sessionCount: 0, lastDate: null });
    });

    // Count distinct session dates per workout
    const dateSets = new Map();
    this.sessions.forEach((session) => {
      if (!map.has(session.workoutId)) return;
      const dayKey = this.getLocalDateKey(new Date(session.date));
      if (!dateSets.has(session.workoutId)) {
        dateSets.set(session.workoutId, new Set());
      }
      dateSets.get(session.workoutId).add(dayKey);

      const entry = map.get(session.workoutId);
      if (!entry.lastDate || new Date(session.date) > new Date(entry.lastDate)) {
        entry.lastDate = session.date;
      }
    });

    dateSets.forEach((set, workoutId) => {
      const entry = map.get(workoutId);
      if (entry) entry.sessionCount = set.size;
    });

    // Fold in workout history entries too (explicit finishes)
    this.workoutHistory.forEach((entry) => {
      const stat = map.get(entry.workoutId);
      if (!stat) return;
      if (!stat.lastDate || new Date(entry.date) > new Date(stat.lastDate)) {
        stat.lastDate = entry.date;
      }
    });

    return map;
  }

  sortWorkoutsForManager(statsMap) {
    const sorted = [...this.workouts];
    const byName = (a, b) => a.name.localeCompare(b.name);

    switch (this.workoutManagerSort) {
      case "alpha":
        sorted.sort(byName);
        break;
      case "recent":
        sorted.sort((a, b) => {
          const la = statsMap.get(a.id)?.lastDate || null;
          const lb = statsMap.get(b.id)?.lastDate || null;
          if (la && lb) return new Date(lb) - new Date(la);
          if (la) return -1;
          if (lb) return 1;
          return byName(a, b);
        });
        break;
      case "size":
        sorted.sort((a, b) => {
          const diff = (b.exercises?.length || 0) - (a.exercises?.length || 0);
          return diff !== 0 ? diff : byName(a, b);
        });
        break;
      case "favorite":
      default:
        sorted.sort((a, b) => {
          if (!!b.favorite !== !!a.favorite) return b.favorite ? 1 : -1;
          return byName(a, b);
        });
    }

    return sorted;
  }

  // ============================================
  // Coach Performance Summary
  // ============================================

  updateCoachSummaryOutput(showToast = false) {
    const output = document.getElementById("coachSummaryOutput");
    if (!output) return;

    output.value = this.buildCoachPerformanceSummary();
    output.scrollTop = 0;
    this.renderCoachPerformanceCharts();

    if (showToast) {
      this.showSuccessMessage("Coach summary refreshed");
    }
  }

  copyCoachSummary() {
    const output = document.getElementById("coachSummaryOutput");
    const summary = output?.value || this.buildCoachPerformanceSummary();

    if (!summary) return;

    if (navigator.clipboard?.writeText) {
      navigator.clipboard
        .writeText(summary)
        .then(() => {
          this.showSuccessMessage("Coach summary copied");
        })
        .catch(() => {
          if (output) {
            output.select();
            document.execCommand("copy");
            this.showSuccessMessage("Coach summary copied");
          }
        });
      return;
    }

    if (output) {
      output.select();
      document.execCommand("copy");
      this.showSuccessMessage("Coach summary copied");
    }
  }

  downloadCoachSummary() {
    const summary = this.buildCoachPerformanceSummary();
    const blob = new Blob([summary], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `coach-performance-summary-${this.getLocalDateKey()}.md`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    this.showSuccessMessage("Coach summary downloaded");
  }

  buildCoachPerformanceSummary() {
    const athleteName = localStorage.getItem("userName")?.trim() || "Athlete";
    const sessions = [...this.sessions];
    const history = [...this.workoutHistory];
    const totalSets = sessions.reduce(
      (sum, session) => sum + (session.sets?.length || 0),
      0,
    );
    const totalVolume = sessions.reduce(
      (sum, session) => sum + this.calculateVolume(session.sets || []),
      0,
    );
    const distinctExercises = new Set(
      sessions.map((session) => session.exerciseName),
    ).size;

    const recentWindowDays = 30;
    const recentCutoff = new Date();
    recentCutoff.setDate(recentCutoff.getDate() - recentWindowDays);

    const recentSessions = sessions.filter(
      (session) => new Date(session.date) >= recentCutoff,
    );
    const recentWorkouts = history.filter(
      (entry) => new Date(entry.date) >= recentCutoff,
    );

    const recentSets = recentSessions.reduce(
      (sum, session) => sum + (session.sets?.length || 0),
      0,
    );
    const recentVolume = recentSessions.reduce(
      (sum, session) => sum + this.calculateVolume(session.sets || []),
      0,
    );

    const recentWorkoutCount =
      recentWorkouts.length ||
      this.countUniqueWorkoutsFromSessions(recentSessions);
    const workoutsLogged = history.length || this.estimateWorkoutsLogged();
    const averageWorkoutsPerWeek =
      recentWorkoutCount === 0
        ? "0.0"
        : (recentWorkoutCount / (recentWindowDays / 7)).toFixed(1);

    const streaks = this.getStreaksFromDates(this.getActivityDateKeys());
    const prCounts = this.getPrCounts(sessions, recentSessions);

    const firstLog = this.getBoundaryDate(
      [...history.map((h) => h.date), ...sessions.map((s) => s.date)],
      "min",
    );
    const latestLog = this.getBoundaryDate(
      [...history.map((h) => h.date), ...sessions.map((s) => s.date)],
      "max",
    );

    const muscleFocus = this.describeTopCounts(
      recentSessions.map((session) => session.muscleGroup),
    );
    const exerciseFocus = this.describeTopCounts(
      recentSessions.map((session) => session.exerciseName),
    );
    const templateFocus = this.describeTopCounts(
      history.length
        ? history.map((entry) => entry.workoutName)
        : sessions.map((session) => session.workoutName || "Unlabeled workout"),
      3,
      "Not enough workouts logged yet",
    );

    const averageSetsPerWorkout = this.calculateAverageSetsPerWorkout();
    const lastWorkoutLine = this.describeLatestWorkout();
    const frequencySummary = this.buildTrainingFrequencySection();
    const exerciseCount7 = this.buildExerciseCountSection(7);
    const exerciseCount28 = this.buildExerciseCountSection(28);
    const intensitySection = this.buildIntensitySection();
    const densitySection = this.buildDensitySection();
    const progressSection = this.buildProgressQualitySection();
    const coreSection = this.buildCoreTrainingSection();
    const recencySection = this.buildRecencyInsightsSection();

    return (
      `# Coach Performance Summary\n\n` +
      `**Athlete:** ${athleteName}\n` +
      `**Last updated:** ${this.formatDate(new Date())}\n\n` +
      `## Lifetime Snapshot\n` +
      `- Workouts logged: ${workoutsLogged}\n` +
      `- Exercise sessions logged: ${sessions.length}\n` +
      `- Sets captured: ${totalSets}\n` +
      `- Training volume moved: ${this.formatNumber(totalVolume)} kg-reps\n` +
      `- Distinct exercises trained: ${distinctExercises}\n` +
      `- First log: ${firstLog || "—"} | Most recent: ${latestLog || "—"}\n` +
      `- Consistency: current streak ${streaks.current} day${
        streaks.current === 1 ? "" : "s"
      } · best streak ${streaks.best} day${streaks.best === 1 ? "" : "s"}\n\n` +
      `## Recent Focus (last ${recentWindowDays} days)\n` +
      `- Workouts completed: ${recentWorkoutCount} (~${averageWorkoutsPerWeek}/wk)\n` +
      `- Sets logged: ${recentSets} | Volume: ${this.formatNumber(
        recentVolume,
      )} kg-reps\n` +
      `- Most-used muscle groups: ${muscleFocus}\n` +
      `- Frequently trained exercises: ${exerciseFocus}\n` +
      `- PR highlights: ${prCounts.recentWeight} weight · ${
        prCounts.recentVolume
      } volume in the window\n` +
      `- Latest activity: ${lastWorkoutLine}\n\n` +
      `## Exercises count (7 days)\n${exerciseCount7}\n` +
      `\n## Exercises count (28 days)\n${exerciseCount28}\n` +
      `## Workout Patterns\n` +
      `- Favorite templates: ${templateFocus}\n` +
      `- Typical sets per workout: ${averageSetsPerWorkout}\n` +
      `- Total PRs to date: ${prCounts.weight} weight | ${
        prCounts.volume
      } volume\n\n` +
      `## Training Frequency & Consistency\n${frequencySummary}\n` +
      `\n## Intensity & Effort\n${intensitySection}\n` +
      `\n## Session Density & Recoverability\n${densitySection}\n` +
      `\n## Progress Quality\n${progressSection}\n` +
      `\n## Core Training Classification\n${coreSection}\n` +
      `\n## Recency-Weighted Insights\n${recencySection}\n`
    );
  }

  buildTrainingFrequencySection() {
    const freq7 = this.getTrainingFrequencyMetrics(7);
    const freq14 = this.getTrainingFrequencyMetrics(14);
    const freq28 = this.getTrainingFrequencyMetrics(28);

    const consistencyBand = this.getConsistencyBand(
      freq7.sessionsPerWeek,
      freq28.sessionsPerWeek,
    );

    return [
      `- Sessions per week (rolling): ${freq7.sessionsPerWeek} (7d) · ${freq14.sessionsPerWeek} (14d) · ${freq28.sessionsPerWeek} (28d)`,
      `- Upper vs lower (7d): ${freq7.upperPerWeek} upper · ${freq7.lowerPerWeek} lower · ${freq7.mixedPerWeek} mixed`,
      `- Upper vs lower (28d): ${freq28.upperPerWeek} upper · ${freq28.lowerPerWeek} lower · ${freq28.mixedPerWeek} mixed`,
      `- Consistency band: ${consistencyBand}`,
    ].join("\n");
  }

  getTrainingFrequencyMetrics(windowDays) {
    const sessionsInWindow = this.getSessionsWithinDays(windowDays);
    const workouts = this.groupSessionsByWorkout(sessionsInWindow);
    const weeks = Math.max(1, windowDays / 7);

    const sessionPerWeek = (workouts.length / weeks).toFixed(1);
    const focusCounts = workouts.reduce(
      (acc, workout) => {
        if (workout.focus === "upper") acc.upper += 1;
        else if (workout.focus === "lower") acc.lower += 1;
        else acc.mixed += 1;
        return acc;
      },
      { upper: 0, lower: 0, mixed: 0 },
    );

    return {
      sessionsPerWeek: sessionPerWeek,
      upperPerWeek: (focusCounts.upper / weeks).toFixed(1),
      lowerPerWeek: (focusCounts.lower / weeks).toFixed(1),
      mixedPerWeek: (focusCounts.mixed / weeks).toFixed(1),
    };
  }

  getConsistencyBand(current, baseline) {
    if (!baseline || baseline === "0.0") return "Not enough data";
    const currentNum = parseFloat(current);
    const baselineNum = parseFloat(baseline);
    if (currentNum >= baselineNum * 0.9) return "High (tracking to baseline)";
    if (currentNum >= baselineNum * 0.6)
      return "Moderate (slightly under baseline)";
    return "Low (below typical cadence)";
  }

  buildMuscleExposureSection(windowDays, includeWindowLabel = false) {
    const sessionsInWindow = this.getSessionsWithinDays(windowDays);
    if (!sessionsInWindow.length) return "- No sessions logged in this window";

    const exposure = this.getMuscleExposureBreakdown(sessionsInWindow);
    const totalVolume = exposure.reduce((sum, item) => sum + item.volume, 0);

    const rows = exposure
      .sort((a, b) => b.sets - a.sets)
      .map((item) => {
        const pct =
          totalVolume > 0 ? Math.round((item.volume / totalVolume) * 100) : 0;
        return `- ${item.muscle}: ${item.sets} sets (${pct}% volume) across ${item.sessions} sessions. ${item.status}`;
      });

    if (includeWindowLabel) {
      rows.unshift(`Window: last ${windowDays} days`);
    }

    return rows.join("\n");
  }

  buildExerciseCountSection(windowDays) {
    const sessionsInWindow = this.getSessionsWithinDays(windowDays);
    if (!sessionsInWindow.length) return "- No sessions logged in this window";

    const totals = new Map();

    sessionsInWindow.forEach((session) => {
      const name = session.exerciseName || "Unspecified exercise";
      const sets = session.sets || [];
      const reps = sets.reduce((sum, set) => sum + (set.reps || 0), 0);
      const volume = this.calculateVolume(sets);
      const current = totals.get(name) || { reps: 0, volume: 0 };
      totals.set(name, {
        reps: current.reps + reps,
        volume: current.volume + volume,
      });
    });

    return Array.from(totals.entries())
      .sort((a, b) => {
        if (b[1].reps !== a[1].reps) return b[1].reps - a[1].reps;
        return b[1].volume - a[1].volume;
      })
      .map(
        ([name, stats]) =>
          `- ${name}: ${stats.reps} reps | ${this.formatNumber(stats.volume)} kg`,
      )
      .join("\n");
  }

  getMuscleExposureBreakdown(sessionList) {
    const thresholds = { under: 6, productive: 12, high: 20 };
    const exposureMap = new Map();

    sessionList.forEach((session) => {
      const muscle = session.muscleGroup || "Unspecified";
      const sets = session.sets?.length || 0;
      const volume = this.calculateVolume(session.sets || []);
      const current = exposureMap.get(muscle) || {
        sets: 0,
        volume: 0,
        sessions: 0,
      };
      exposureMap.set(muscle, {
        sets: current.sets + sets,
        volume: current.volume + volume,
        sessions: current.sessions + 1,
      });
    });

    return Array.from(exposureMap.entries()).map(([muscle, stats]) => ({
      muscle,
      ...stats,
      status: this.classifyExposureStatus(stats.sets, thresholds),
    }));
  }

  classifyExposureStatus(sets, thresholds) {
    if (sets === 0) return "No exposure";
    if (sets < thresholds.under) return "Underexposed";
    if (sets < thresholds.productive) return "Productive";
    if (sets < thresholds.high) return "High";
    return "Excessive";
  }

  buildIntensitySection() {
    const summary7 = this.getEffortDistribution(7);
    const summary28 = this.getEffortDistribution(28);

    return [
      `- Effort per workout uses inferred banding from rep drop-off and load; RPE not logged.`,
      `- Distribution (7d): ${summary7}`,
      `- Distribution (28d): ${summary28}`,
    ].join("\n");
  }

  getEffortDistribution(windowDays) {
    const sessionsInWindow = this.getSessionsWithinDays(windowDays);
    const workouts = this.groupSessionsByWorkout(sessionsInWindow);
    if (!workouts.length) return "no data";

    const counts = { Easy: 0, Moderate: 0, Hard: 0, "Very Hard": 0 };

    workouts.forEach((workout) => {
      const band = this.getWorkoutEffortBand(workout);
      counts[band] += 1;
    });

    const total = workouts.length;
    return Object.entries(counts)
      .map(([band, count]) => `${band} ${Math.round((count / total) * 100)}%`)
      .join(" · ");
  }

  getWorkoutEffortBand(workout) {
    if (!workout.sets) return "Easy";
    const allSets = workout.sets;
    if (!allSets.length) return "Easy";

    const reps = allSets.map((set) => set.reps || 0).filter((r) => r > 0);
    const weights = allSets.map((set) => set.weight_kg || 0);
    const volume = workout.volume || 0;
    const avgLoad = reps.length
      ? volume / reps.reduce((sum, r) => sum + r, 0)
      : 0;
    const maxReps = reps.length ? Math.max(...reps) : 0;
    const minReps = reps.length ? Math.min(...reps) : 0;
    const repDrop = maxReps - minReps;
    const maxWeight = weights.length ? Math.max(...weights) : 0;

    if (repDrop >= 4 || avgLoad >= 90 || maxWeight >= 120) return "Very Hard";
    if (repDrop >= 3 || avgLoad >= 65 || maxWeight >= 90) return "Hard";
    if (repDrop >= 1 || avgLoad >= 40 || maxWeight >= 60) return "Moderate";
    return "Easy";
  }

  buildDensitySection() {
    const last7 = this.getSessionDensityMetrics(7);
    const prior7 = this.getSessionDensityMetrics(7, 7);

    const trend = this.describeDensityTrend(
      last7.setsPerHour,
      prior7.setsPerHour,
    );

    return [
      `- Avg session duration (estimated): ${last7.avgDuration} min`,
      `- Sets per hour: ${last7.setsPerHour} | Volume per minute: ${last7.volumePerMinute} kg`,
      `- Density trend vs prior week: ${trend}`,
    ].join("\n");
  }

  getSessionDensityMetrics(windowDays, offsetDays = 0) {
    const end = new Date();
    end.setDate(end.getDate() - offsetDays);
    const start = new Date();
    start.setDate(start.getDate() - windowDays - offsetDays);

    const sessionsInWindow = this.sessions.filter((session) => {
      if (!session.date) return false;
      const sessionDate = new Date(session.date);
      return sessionDate >= start && sessionDate < end;
    });

    const workouts = this.groupSessionsByWorkout(sessionsInWindow);
    if (!workouts.length) {
      return { avgDuration: "—", setsPerHour: "0.0", volumePerMinute: "0.0" };
    }

    const totals = workouts.reduce(
      (acc, workout) => {
        const estimatedDuration = Math.max(20, workout.setCount * 3);
        acc.duration += estimatedDuration;
        acc.sets += workout.setCount;
        acc.volume += workout.volume;
        return acc;
      },
      { duration: 0, sets: 0, volume: 0 },
    );

    const avgDuration = Math.round(totals.duration / workouts.length);
    const setsPerHour = (
      (totals.sets / Math.max(1, totals.duration)) *
      60
    ).toFixed(1);
    const volumePerMinute = (
      totals.volume / Math.max(1, totals.duration)
    ).toFixed(1);

    return { avgDuration, setsPerHour, volumePerMinute };
  }

  describeDensityTrend(current, prior) {
    const currentNum = parseFloat(current || "0");
    const priorNum = parseFloat(prior || "0");
    if (!priorNum) return "Not enough data";
    if (currentNum > priorNum * 1.05) return "↑ denser than last week";
    if (currentNum < priorNum * 0.95) return "↓ lighter density";
    return "→ steady";
  }

  buildLowerBodySection() {
    const last7 = this.getTrainingFrequencyMetrics(7);
    const ratio = this.getUpperLowerVolumeRatio(28);

    const warning =
      parseFloat(last7.lowerPerWeek) <= 1
        ? "⚠ Legs trained once or less in the last 7 days"
        : "Lower-body frequency on track";

    return [
      `- Lower-body frequency flag: ${warning}`,
      `- Upper vs lower volume ratio (28d): ${ratio.ratio} (${ratio.label})`,
    ].join("\n");
  }

  getUpperLowerVolumeRatio(windowDays) {
    const sessionsInWindow = this.getSessionsWithinDays(windowDays);
    let upperVolume = 0;
    let lowerVolume = 0;

    sessionsInWindow.forEach((session) => {
      const volume = this.calculateVolume(session.sets || []);
      const bucket = this.classifyMuscleGroup(session.muscleGroup);
      if (bucket === "upper") upperVolume += volume;
      else if (bucket === "lower") lowerVolume += volume;
    });

    const ratioValue =
      upperVolume === 0 && lowerVolume === 0
        ? 1
        : lowerVolume / Math.max(upperVolume, 1);

    let label = "Balanced";
    if (ratioValue < 0.65) label = "Upper-dominant";
    else if (ratioValue > 1.35) label = "Lower-dominant";

    return { ratio: ratioValue.toFixed(2), label };
  }

  buildProgressQualitySection() {
    const insights = this.getProgressQualityInsights(28);
    if (!insights.length)
      return "- Not enough repeated sessions to judge progress";
    return insights.map((line) => `- ${line}`).join("\n");
  }

  getProgressQualityInsights(windowDays) {
    const sessionsInWindow = this.getSessionsWithinDays(windowDays);
    const byExercise = new Map();

    sessionsInWindow.forEach((session) => {
      const key = session.exerciseName || "Exercise";
      const list = byExercise.get(key) || [];
      list.push(session);
      byExercise.set(key, list);
    });

    const insights = [];

    byExercise.forEach((list, exercise) => {
      if (list.length < 2) return;
      const sorted = list.sort((a, b) => new Date(a.date) - new Date(b.date));
      const latest = sorted[sorted.length - 1];
      const previous = sorted[sorted.length - 2];

      const latestVolume = this.calculateVolume(latest.sets || []);
      const previousVolume = this.calculateVolume(previous.sets || []);
      const volumeChange = previousVolume
        ? (latestVolume - previousVolume) / previousVolume
        : 0;

      const latestAvgReps = this.getAverageReps(latest.sets || []);
      const previousAvgReps = this.getAverageReps(previous.sets || []);
      const repChange = latestAvgReps - previousAvgReps;

      if (Math.abs(volumeChange) < 0.05) {
        insights.push(
          `${exercise}: loads stable (repeat performance) over last two sessions`,
        );
      } else if (volumeChange > 0.1) {
        insights.push(
          `${exercise}: volume trending up ${Math.round(volumeChange * 100)}% over last outing`,
        );
      }

      if (repChange > 1) {
        insights.push(`${exercise}: reps before failure increasing (inferred)`);
      }
    });

    return insights.slice(0, 6);
  }

  getAverageReps(sets) {
    if (!sets?.length) return 0;
    const totalReps = sets.reduce((sum, set) => sum + (set.reps || 0), 0);
    return totalReps / sets.length;
  }

  buildCoreTrainingSection() {
    const summary7 = this.getCoreExposureSummary(7);
    const summary28 = this.getCoreExposureSummary(28);

    const redundancyFlag =
      summary7.dominantShare > 0.5
        ? `⚠ ${summary7.dominantFunction} dominates (~${Math.round(summary7.dominantShare * 100)}%)`
        : "Balanced mix across functions";

    const describe = (summary, label) =>
      `${label}: ${summary.lines.length ? summary.lines.join(" · ") : "No core work logged"}`;

    return [
      describe(summary7, "7d"),
      describe(summary28, "28d"),
      `Redundancy check: ${redundancyFlag}`,
    ].join("\n");
  }

  getCoreExposureSummary(windowDays) {
    const sessionsInWindow = this.getSessionsWithinDays(windowDays);
    const buckets = new Map();

    sessionsInWindow.forEach((session) => {
      const fn = this.classifyCoreFunction(session.exerciseName || "");
      if (!fn) return;
      const sets = session.sets?.length || 0;
      buckets.set(fn, (buckets.get(fn) || 0) + sets);
    });

    const total = Array.from(buckets.values()).reduce((sum, v) => sum + v, 0);
    const lines = Array.from(buckets.entries()).map(([fn, sets]) => {
      const pct = total ? Math.round((sets / total) * 100) : 0;
      return `${fn}: ${sets} sets (${pct}%)`;
    });

    const dominant = lines.length
      ? lines
          .map((line) => {
            const [fn, rest] = line.split(": ");
            const pctMatch = rest.match(/(\d+)%/);
            const pct = pctMatch ? parseInt(pctMatch[1], 10) / 100 : 0;
            return { fn, pct };
          })
          .sort((a, b) => b.pct - a.pct)[0]
      : { fn: "", pct: 0 };

    return {
      lines,
      dominantFunction: dominant.fn,
      dominantShare: dominant.pct,
    };
  }

  classifyCoreFunction(exerciseName) {
    const name = exerciseName.toLowerCase();
    if (name.includes("pallof") || name.includes("anti-rotation"))
      return "Anti-rotation";
    if (
      name.includes("plank") ||
      name.includes("rollout") ||
      name.includes("dead bug")
    )
      return "Anti-extension";
    if (name.includes("carry") || name.includes("farmers"))
      return "Anti-extension";
    if (
      name.includes("side bend") ||
      name.includes("side plank") ||
      name.includes("windmill")
    )
      return "Lateral flexion";
    if (
      name.includes("crunch") ||
      name.includes("sit-up") ||
      name.includes("leg raise") ||
      name.includes("toes to bar")
    )
      return "Flexion/hip flexion";
    return "";
  }

  buildRecencyInsightsSection() {
    const sessions = this.getSessionsWithinDays(10);
    if (!sessions.length) return "- No activity in the last 10 days";

    const muscleExposure = this.getMuscleExposureBreakdown(sessions)
      .sort((a, b) => b.sets - a.sets)
      .slice(0, 3)
      .map((item) => `${item.muscle} (${item.sets} sets)`)
      .join(", ");

    const effort = this.getEffortDistribution(10);

    const gaps = this.getMuscleExposureBreakdown(sessions)
      .filter((item) => item.status === "Underexposed")
      .map((item) => item.muscle)
      .slice(0, 2)
      .join(", ");

    return [
      `- Recent microcycle (10d): focus on ${muscleExposure || "n/a"}`,
      `- Intensity mix: ${effort}`,
      `- Gaps/overloads: ${gaps || "none flagged"}`,
    ].join("\n");
  }

  buildTransparencySection() {
    const completeness = this.getDataCompleteness(28);
    const underReporting = completeness.flag;

    return [
      `- Data completeness: ${completeness.score}% (${completeness.confidence} confidence)`,
      `- Under-reporting watch: ${underReporting}`,
    ].join("\n");
  }

  getDataCompleteness(windowDays) {
    const sessionsInWindow = this.getSessionsWithinDays(windowDays);
    const workouts = this.groupSessionsByWorkout(sessionsInWindow);
    const uniqueDays = new Set(
      workouts.map((workout) => this.getLocalDateKey(workout.date)),
    );
    const expectedPerWeek = 4;
    const expectedTotal = expectedPerWeek * (windowDays / 7);
    const score = Math.min(
      100,
      Math.round((uniqueDays.size / expectedTotal) * 100),
    );

    let confidence = "Low";
    if (score >= 75) confidence = "High";
    else if (score >= 40) confidence = "Medium";

    const weekly28 = this.getTrainingFrequencyMetrics(28);
    const weekly7 = this.getTrainingFrequencyMetrics(7);
    const flag =
      parseFloat(weekly7.sessionsPerWeek) <
      parseFloat(weekly28.sessionsPerWeek) * 0.5
        ? "⚠ Recent logging well below baseline"
        : "No obvious under-reporting";

    return { score, confidence, flag };
  }

  groupSessionsByWorkout(sessionList) {
    const grouped = new Map();
    sessionList.forEach((session) => {
      if (!session.date) return;
      const key = `${this.getLocalDateKey(new Date(session.date))}-${
        session.workoutId || session.workoutName || "workout"
      }`;
      const entry = grouped.get(key) || {
        id: key,
        date: new Date(session.date),
        workoutName: session.workoutName || "Unlabeled workout",
        setCount: 0,
        volume: 0,
        focusCounts: { upper: 0, lower: 0, core: 0, other: 0 },
        sets: [],
        sessions: [],
      };

      const muscleBucket = this.classifyMuscleGroup(session.muscleGroup);
      entry.focusCounts[muscleBucket] =
        (entry.focusCounts[muscleBucket] || 0) + 1;
      entry.setCount += session.sets?.length || 0;
      entry.volume += this.calculateVolume(session.sets || []);
      entry.sets.push(...(session.sets || []));
      entry.sessions.push(session);

      grouped.set(key, entry);
    });

    return Array.from(grouped.values()).map((entry) => ({
      ...entry,
      focus: this.getWorkoutFocus(entry.focusCounts),
    }));
  }

  classifyMuscleGroup(muscle) {
    const name = (muscle || "").toLowerCase();
    const lowerGroups = [
      "quads",
      "hamstrings",
      "glutes",
      "calves",
      "legs",
      "lower back",
      "adductors",
      "abductors",
      "hips",
    ];
    const upperGroups = [
      "back",
      "chest",
      "shoulders",
      "traps",
      "trapezius",
      "triceps",
      "biceps",
      "forearms",
      "upper",
    ];
    const coreGroups = ["core", "abs", "obliques"];

    if (lowerGroups.some((group) => name.includes(group))) return "lower";
    if (upperGroups.some((group) => name.includes(group))) return "upper";
    if (coreGroups.some((group) => name.includes(group))) return "core";
    return "other";
  }

  getWorkoutFocus(counts) {
    const { upper = 0, lower = 0, core = 0, other = 0 } = counts || {};
    if (upper > lower && upper >= core && upper >= other) return "upper";
    if (lower > upper && lower >= core && lower >= other) return "lower";
    if (core > upper && core > lower) return "core";
    return "mixed";
  }

  getSessionsWithinDays(windowDays) {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - windowDays);
    return this.sessions.filter((session) => {
      if (!session.date) return false;
      const sessionDate = new Date(session.date);
      return sessionDate >= cutoff;
    });
  }

  getActivityDateKeys() {
    const keys = new Set();

    this.workoutHistory.forEach((entry) => {
      if (entry.date) {
        keys.add(this.getLocalDateKey(new Date(entry.date)));
      }
    });

    this.sessions.forEach((session) => {
      if (session.date) {
        keys.add(this.getLocalDateKey(new Date(session.date)));
      }
    });

    return keys;
  }

  getStreaksFromDates(dateKeys) {
    if (!dateKeys || dateKeys.size === 0) {
      return { current: 0, best: 0 };
    }

    const sorted = Array.from(dateKeys)
      .map((key) => new Date(key))
      .sort((a, b) => a.getTime() - b.getTime());

    let best = 1;
    let currentRun = 1;

    for (let i = 1; i < sorted.length; i++) {
      const diffDays =
        (sorted[i].getTime() - sorted[i - 1].getTime()) / 86400000;
      if (Math.round(diffDays) === 1) {
        currentRun += 1;
        best = Math.max(best, currentRun);
      } else {
        currentRun = 1;
      }
    }

    let current = 0;
    const today = new Date();
    while (dateKeys.has(this.getLocalDateKey(today))) {
      current += 1;
      today.setDate(today.getDate() - 1);
    }

    return { current, best };
  }

  getBoundaryDate(dateStrings, direction = "min") {
    const validDates = dateStrings
      .map((d) => (d ? new Date(d) : null))
      .filter((d) => d && !isNaN(d));

    if (validDates.length === 0) return null;

    const target = validDates.reduce((acc, current) => {
      if (direction === "min") {
        return current < acc ? current : acc;
      }
      return current > acc ? current : acc;
    });

    return this.formatDate(target);
  }

  describeTopCounts(items, limit = 3, fallback = "No data yet") {
    const counts = new Map();

    items
      .filter(Boolean)
      .forEach((item) => counts.set(item, (counts.get(item) || 0) + 1));

    if (counts.size === 0) return fallback;

    const sorted = Array.from(counts.entries()).sort(
      (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]),
    );

    return sorted
      .slice(0, limit)
      .map(([name, count]) => `${name} (${count})`)
      .join(", ");
  }

  estimateWorkoutsLogged() {
    if (!this.sessions.length) return 0;

    const uniqueDays = new Set(
      this.sessions.map(
        (session) =>
          `${this.getLocalDateKey(new Date(session.date))}-${
            session.workoutId || session.workoutName || "workout"
          }`,
      ),
    );

    return uniqueDays.size;
  }

  countUniqueWorkoutsFromSessions(sessionList) {
    if (!sessionList?.length) return 0;

    const uniqueDays = new Set(
      sessionList.map(
        (session) =>
          `${this.getLocalDateKey(new Date(session.date))}-${
            session.workoutId || session.workoutName || "workout"
          }`,
      ),
    );

    return uniqueDays.size;
  }

  calculateAverageSetsPerWorkout() {
    if (this.workoutHistory.length) {
      const totals = this.workoutHistory.reduce(
        (sum, entry) => sum + (entry.totalSets || 0),
        0,
      );
      return `${(totals / Math.max(1, this.workoutHistory.length)).toFixed(
        1,
      )} sets`;
    }

    if (!this.sessions.length) return "—";

    const grouped = new Map();

    this.sessions.forEach((session) => {
      const key = `${this.getLocalDateKey(new Date(session.date))}-${
        session.workoutId || session.workoutName || "workout"
      }`;
      const current = grouped.get(key) || 0;
      grouped.set(key, current + (session.sets?.length || 0));
    });

    const average =
      Array.from(grouped.values()).reduce((sum, sets) => sum + sets, 0) /
      Math.max(1, grouped.size);

    return `${average.toFixed(1)} sets`;
  }

  getPrCounts(allSessions, recentSessions) {
    const lifetime = { weight: 0, volume: 0 };
    const recent = { weight: 0, volume: 0 };

    allSessions.forEach((session) => {
      if (session.pr?.weight) lifetime.weight += 1;
      if (session.pr?.volume) lifetime.volume += 1;
    });

    recentSessions.forEach((session) => {
      if (session.pr?.weight) recent.weight += 1;
      if (session.pr?.volume) recent.volume += 1;
    });

    return {
      weight: lifetime.weight,
      volume: lifetime.volume,
      recentWeight: recent.weight,
      recentVolume: recent.volume,
    };
  }

  buildExerciseHighlights() {
    if (!this.sessions.length) return "- No exercise data logged yet\n";

    const stats = new Map();

    this.sessions.forEach((session) => {
      const key = session.exerciseName || "Exercise";
      const entry = stats.get(key) || {
        count: 0,
        totalVolume: 0,
        heaviest: 0,
        lastDate: null,
      };

      entry.count += 1;
      entry.totalVolume += this.calculateVolume(session.sets || []);

      const sessionHeaviest = Math.max(
        0,
        ...(session.sets || []).map((set) => set.weight_kg || 0),
      );
      entry.heaviest = Math.max(entry.heaviest, sessionHeaviest);

      const sessionDate = session.date ? new Date(session.date) : null;
      if (sessionDate && (!entry.lastDate || sessionDate > entry.lastDate)) {
        entry.lastDate = sessionDate;
      }

      stats.set(key, entry);
    });

    const sorted = Array.from(stats.entries()).sort(
      (a, b) => b[1].heaviest - a[1].heaviest || b[1].count - a[1].count,
    );

    return (
      sorted
        .slice(0, 5)
        .map(([name, data]) => {
          const averageVolume = data.totalVolume / Math.max(1, data.count);
          return `- ${name}: last on ${
            data.lastDate ? this.formatDate(data.lastDate) : "—"
          }, heaviest set ${data.heaviest ? `${data.heaviest} kg` : "—"}, avg volume ${this.formatNumber(
            averageVolume,
          )} kg-reps/session`;
        })
        .join("\n") + "\n"
    );
  }

  describeLatestWorkout() {
    if (this.workoutHistory.length > 0) {
      const latest = this.workoutHistory[0];
      return `${latest.workoutName || "Workout"} on ${this.formatDate(
        new Date(latest.date),
      )}`;
    }

    if (this.sessions.length > 0) {
      const latest = this.sessions
        .slice()
        .sort((a, b) => new Date(b.date) - new Date(a.date))[0];
      return `${latest.workoutName || latest.exerciseName || "Workout"} on ${this.formatDate(
        new Date(latest.date),
      )}`;
    }

    return "No workouts logged yet";
  }

  formatNumber(value) {
    if (typeof value !== "number" || isNaN(value)) return "0.0";
    return value.toLocaleString("en-US", {
      maximumFractionDigits: 1,
      minimumFractionDigits: 1,
    });
  }

  // ============================================
  // Helper Functions
  // ============================================

  exportData() {
    const exportData = {
      version: "2.0",
      exportType: "full",
      exportDate: new Date().toISOString(),
      sessions: this.sessions,
      workouts: this.workouts,
      exerciseLibrary: this.exerciseLibrary,
      // Benchmark measurements and check-ins from the insights page.
      maintenanceLog: this._readMaintenanceLog() || undefined,
    };

    const dataStr = JSON.stringify(exportData, null, 2);
    const dataBlob = new Blob([dataStr], { type: "application/json" });

    const url = URL.createObjectURL(dataBlob);
    const link = document.createElement("a");
    link.href = url;

    const dateStr = new Date().toISOString().split("T")[0];
    link.download = `workout-tracker-backup-${dateStr}.json`;

    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    const totalItems =
      this.sessions.length + this.workouts.length + this.exerciseLibrary.length;
    this.showSuccessMessage(
      `Data exported! ${this.sessions.length} sessions, ${this.workouts.length} workouts, ${this.exerciseLibrary.length} exercises`,
    );
  }

  exportSelectedWorkoutSession() {
    if (!this.workoutHistory.length) {
      alert("No workout sessions to export yet");
      return;
    }

    const selectedEntry =
      this.workoutHistory.find(
        (entry) => entry.id === this.selectedHistoryId,
      ) || this.workoutHistory[0];

    if (!selectedEntry) {
      alert("Select a workout from history to export");
      return;
    }

    const sessionDateKey = this.getLocalDateKey(new Date(selectedEntry.date));
    const sessionsForDay = this.sessions.filter(
      (session) =>
        session.workoutId === selectedEntry.workoutId &&
        this.getLocalDateKey(new Date(session.date)) === sessionDateKey,
    );

    const matchingWorkout = this.workouts.find(
      (workout) => workout.id === selectedEntry.workoutId,
    );

    const exportPayload = {
      version: "2.1",
      exportType: "workout-session",
      exportDate: new Date().toISOString(),
      workoutSummary: selectedEntry,
      sessions: sessionsForDay,
      ...(matchingWorkout ? { workout: matchingWorkout } : {}),
    };

    const dataStr = JSON.stringify(exportPayload, null, 2);
    const dataBlob = new Blob([dataStr], { type: "application/json" });

    const url = URL.createObjectURL(dataBlob);
    const link = document.createElement("a");
    link.href = url;

    const sanitizedName = selectedEntry.workoutName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-");
    link.download = `workout-session-${
      sanitizedName || "export"
    }-${sessionDateKey}.json`;

    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    this.showSuccessMessage(
      `Session for "${selectedEntry.workoutName}" exported with ${sessionsForDay.length} exercise logs.`,
    );
  }

  exportSelectedWorkoutSessionMarkdown() {
    if (!this.workoutHistory.length) {
      alert("No workout sessions to export yet");
      return;
    }

    const selectedEntry =
      this.workoutHistory.find(
        (entry) => entry.id === this.selectedHistoryId,
      ) || this.workoutHistory[0];

    if (!selectedEntry) {
      alert("Select a workout from history to export");
      return;
    }

    const sessionDateKey = this.getLocalDateKey(new Date(selectedEntry.date));
    const sessionsForDay = this.sessions.filter(
      (session) =>
        session.workoutId === selectedEntry.workoutId &&
        this.getLocalDateKey(new Date(session.date)) === sessionDateKey,
    );

    const dateStr = this.formatDate(new Date(selectedEntry.date));
    const exercises = selectedEntry.exercises || [];

    let md = `# ${selectedEntry.workoutName}\n`;
    md += `**Date:** ${dateStr}\n\n`;

    // Summary stats
    md += `## Summary\n\n`;
    md += `| Metric | Value |\n`;
    md += `|--------|-------|\n`;
    md += `| Exercises | ${exercises.length} |\n`;
    md += `| Total Sets | ${selectedEntry.totalSets || 0} |\n`;
    md += `| Total Reps | ${selectedEntry.totalReps || 0} |\n`;
    md += `| Total Volume | ${(selectedEntry.totalVolume || 0).toFixed(1)} kg-reps |\n`;
    md += `| Completion | ${selectedEntry.completionPct || 0}% |\n\n`;

    // Per-exercise breakdown
    md += `## Exercises\n\n`;

    exercises.forEach((exercise) => {
      md += `### ${exercise.name}\n`;
      md += `*${exercise.muscleGroup || "—"}*\n\n`;
      md += `- **Sets:** ${exercise.sets}\n`;
      md += `- **Reps:** ${exercise.reps}\n`;
      if (exercise.volume > 0) {
        md += `- **Volume:** ${exercise.volume.toFixed(1)} kg-reps\n`;
      }
      md += `\n`;
    });

    // Detailed set-by-set log from sessions
    if (sessionsForDay.length > 0) {
      md += `## Set-by-Set Log\n\n`;

      sessionsForDay.forEach((session) => {
        md += `### ${session.exerciseName}\n\n`;
        md += `| Set | Reps | Weight (kg) | Volume (kg-reps) |\n`;
        md += `|-----|------|-------------|------------------|\n`;

        (session.sets || []).forEach((set, i) => {
          const reps = set.reps || 0;
          const weight = set.weight_kg || 0;
          const vol = (reps * weight).toFixed(1);
          md += `| ${i + 1} | ${reps} | ${weight} | ${vol} |\n`;
        });
        md += `\n`;
      });
    }

    md += `---\n*Exported from Workout Tracker on ${new Date().toLocaleDateString()}*\n`;

    const dataBlob = new Blob([md], { type: "text/markdown" });
    const url = URL.createObjectURL(dataBlob);
    const link = document.createElement("a");
    link.href = url;

    const sanitizedName = selectedEntry.workoutName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-");
    link.download = `workout-${sanitizedName || "export"}-${sessionDateKey}.md`;

    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    this.showSuccessMessage(
      `Session summary for "${selectedEntry.workoutName}" exported as Markdown.`,
    );
  }

  exportWorkout(workoutId) {
    const workout = this.workouts.find((w) => w.id === workoutId);
    if (!workout) {
      alert("Workout not found");
      return;
    }

    const dataToExport = {
      version: "2.0",
      exportType: "workout",
      exportDate: new Date().toISOString(),
      workout,
    };

    const dataStr = JSON.stringify(dataToExport, null, 2);
    const dataBlob = new Blob([dataStr], { type: "application/json" });

    const url = URL.createObjectURL(dataBlob);
    const link = document.createElement("a");
    link.href = url;

    const dateStr = new Date().toISOString().split("T")[0];
    const sanitizedName = workout.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-");
    link.download = `workout-${sanitizedName || "export"}-${dateStr}.json`;

    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    this.showSuccessMessage(`Workout "${workout.name}" exported`);
  }

  importData(event) {
    const file = event.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const importedData = JSON.parse(e.target.result);

        const isWorkoutImport =
          importedData.exportType === "workout" ||
          (!!importedData.workout && !importedData.sessions);

        const isWorkoutSessionImport =
          importedData.exportType === "workout-session" ||
          (!!importedData.workoutSummary &&
            Array.isArray(importedData.sessions));

        if (isWorkoutImport) {
          const workout = { ...importedData.workout };

          if (
            !workout ||
            !workout.exercises ||
            !Array.isArray(workout.exercises)
          ) {
            throw new Error("Invalid workout export format");
          }

          if (!workout.name) {
            throw new Error("Workout is missing a name");
          }

          if (!workout.id) {
            workout.id = Date.now();
          }

          const confirmMsg =
            `Import workout "${workout.name}" with ${workout.exercises.length} exercises?` +
            "\n\nIt will be added to your workouts if it doesn't already exist.";

          if (!confirm(confirmMsg)) {
            event.target.value = "";
            return;
          }

          const exists = this.workouts.some(
            (w) => w.name.toLowerCase() === workout.name.toLowerCase(),
          );
          if (!exists) {
            // Generate new ID to avoid conflicts
            workout.id = Date.now();
            this.workouts.push(workout);
            this.saveWorkouts();
            this.renderWorkoutManager();
            this.renderWorkoutList();
            this.showSuccessMessage(`Workout "${workout.name}" imported`);
          } else {
            this.showSuccessMessage(
              `Workout "${workout.name}" already exists (same name). Import skipped.`,
            );
          }

          event.target.value = "";
          return;
        }

        if (isWorkoutSessionImport) {
          const summary = importedData.workoutSummary;

          if (!summary || !summary.workoutName || !summary.date) {
            throw new Error("Invalid workout session export format");
          }

          if (!importedData.sessions || !Array.isArray(importedData.sessions)) {
            throw new Error("Invalid workout session export format");
          }

          const sessionDate = new Date(summary.date);
          let confirmMsg =
            `Import workout session "${
              summary.workoutName
            }" from ${this.formatDate(sessionDate)}?` +
            `\n\nIncludes ${importedData.sessions.length} exercise log${
              importedData.sessions.length === 1 ? "" : "s"
            }.`;

          if (importedData.workout) {
            confirmMsg += "\nAdds the workout template if it's new.";
          }

          if (!confirm(confirmMsg)) {
            event.target.value = "";
            return;
          }

          const results = {
            sessions: { added: 0, skipped: 0 },
            workouts: { added: 0, skipped: 0 },
            history: { added: 0, skipped: 0 },
          };

          let targetWorkoutId = summary.workoutId;

          if (importedData.workout) {
            const workoutName =
              importedData.workout.name || summary.workoutName || "Imported";
            const existingWorkout = this.workouts.find(
              (w) => w.name.toLowerCase() === workoutName.toLowerCase(),
            );

            if (existingWorkout) {
              targetWorkoutId = existingWorkout.id;
              results.workouts.skipped = 1;
            } else {
              const workoutToAdd = { ...importedData.workout };
              workoutToAdd.id = Date.now();
              this.workouts.push(workoutToAdd);
              targetWorkoutId = workoutToAdd.id;
              results.workouts.added = 1;
            }
          }

          const existingSessionIds = new Set(this.sessions.map((s) => s.id));
          importedData.sessions.forEach((session, index) => {
            const sessionCopy = { ...session };
            sessionCopy.workoutId = targetWorkoutId || sessionCopy.workoutId;
            sessionCopy.workoutName =
              summary.workoutName || sessionCopy.workoutName;

            if (!sessionCopy.id || existingSessionIds.has(sessionCopy.id)) {
              sessionCopy.id = Date.now() + index;
            }

            this.sessions.push(sessionCopy);
            results.sessions.added++;
          });

          const summaryToAdd = { ...summary };
          summaryToAdd.workoutId = targetWorkoutId || summaryToAdd.workoutId;

          const hasDuplicateHistory = this.workoutHistory.some(
            (entry) =>
              this.getLocalDateKey(new Date(entry.date)) ===
                this.getLocalDateKey(new Date(summaryToAdd.date)) &&
              entry.workoutId === summaryToAdd.workoutId,
          );

          if (hasDuplicateHistory) {
            results.history.skipped = 1;
          } else {
            if (
              !summaryToAdd.id ||
              this.workoutHistory.some((entry) => entry.id === summaryToAdd.id)
            ) {
              summaryToAdd.id = Date.now();
            }

            this.workoutHistory.unshift(summaryToAdd);
            this.workoutHistory.sort(
              (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
            );
            this.selectedHistoryId = summaryToAdd.id;
            results.history.added = 1;
          }

          this.sessions.sort((a, b) => new Date(b.date) - new Date(a.date));
          this.saveSessions();
          this.saveWorkouts();
          this.saveWorkoutHistory();

          this.renderWorkoutList();
          this.refreshInsights();
          this.renderWorkoutHistoryList(this.selectedHistoryId);

          let message = "Session import complete!\n\n";
          message += `Sessions: ${results.sessions.added} added`;
          if (results.sessions.skipped > 0)
            message += `, ${results.sessions.skipped} skipped`;

          if (importedData.workout) {
            message += `\nWorkouts: ${results.workouts.added} added`;
            if (results.workouts.skipped > 0)
              message += `, ${results.workouts.skipped} skipped`;
          }

          if (results.history.added || results.history.skipped) {
            message += `\nHistory: ${results.history.added} added`;
            if (results.history.skipped > 0)
              message += `, ${results.history.skipped} skipped`;
          }

          this.showSuccessMessage(message);
          event.target.value = "";
          return;
        }

        // Validate the data structure
        if (!importedData.sessions || !Array.isArray(importedData.sessions)) {
          throw new Error("Invalid data format - sessions missing or invalid");
        }

        // Build confirmation message
        let confirmMsg = "Import Data:\n\n";
        confirmMsg += `• ${importedData.sessions.length} sessions\n`;

        if (importedData.workouts) {
          confirmMsg += `• ${importedData.workouts.length} workouts\n`;
        }

        if (importedData.exerciseLibrary) {
          confirmMsg += `• ${importedData.exerciseLibrary.length} exercises\n`;
        }

        confirmMsg +=
          "\nExisting data will be merged (duplicates skipped).\n\nContinue?";

        if (!confirm(confirmMsg)) {
          event.target.value = "";
          return;
        }

        let results = {
          sessions: { added: 0, skipped: 0 },
          workouts: { added: 0, skipped: 0 },
          exercises: { added: 0, skipped: 0 },
        };

        // Import sessions
        const existingSessionIds = new Set(this.sessions.map((s) => s.id));
        importedData.sessions.forEach((session) => {
          if (!existingSessionIds.has(session.id)) {
            this.sessions.push(session);
            results.sessions.added++;
          } else {
            results.sessions.skipped++;
          }
        });

        // Import workouts (if present)
        if (importedData.workouts && Array.isArray(importedData.workouts)) {
          const existingWorkoutNames = new Set(
            this.workouts.map((w) => w.name.toLowerCase()),
          );
          importedData.workouts.forEach((workout) => {
            if (!existingWorkoutNames.has(workout.name.toLowerCase())) {
              // Generate new ID to avoid conflicts
              workout.id = Date.now() + results.workouts.added;
              this.workouts.push(workout);
              results.workouts.added++;
            } else {
              results.workouts.skipped++;
            }
          });
        }

        // Import exercise library (if present)
        if (
          importedData.exerciseLibrary &&
          Array.isArray(importedData.exerciseLibrary)
        ) {
          const existingExerciseNames = new Set(
            this.exerciseLibrary.map((e) => e.name.toLowerCase()),
          );
          importedData.exerciseLibrary.forEach((exercise) => {
            if (!existingExerciseNames.has(exercise.name.toLowerCase())) {
              this.exerciseLibrary.push(exercise);
              results.exercises.added++;
            } else {
              results.exercises.skipped++;
            }
          });
        }

        // Sort sessions by date (newest first)
        this.sessions.sort((a, b) => new Date(b.date) - new Date(a.date));

        // Save everything
        this.saveSessions();
        this.saveWorkouts();
        this.saveExerciseLibrary();
        const benchmarksImported = this._mergeMaintenanceLog(
          importedData.maintenanceLog,
        );

        // Refresh all views
        this.renderWorkoutList();
        if (this.currentExercise) {
          this.showExerciseDetail(this.currentExercise);
        }
        if (
          document
            .getElementById("managementView")
            .classList.contains("hidden") === false
        ) {
          this.renderExerciseLibrary();
          this.renderWorkoutManager();
          this.renderExerciseSelector();
        }

        this.refreshInsights();

        // Build success message
        let message = "Import complete!\n\n";
        message += `Sessions: ${results.sessions.added} added`;
        if (results.sessions.skipped > 0)
          message += `, ${results.sessions.skipped} skipped`;

        if (importedData.workouts) {
          message += `\nWorkouts: ${results.workouts.added} added`;
          if (results.workouts.skipped > 0)
            message += `, ${results.workouts.skipped} skipped`;
        }

        if (importedData.exerciseLibrary) {
          message += `\nExercises: ${results.exercises.added} added`;
          if (results.exercises.skipped > 0)
            message += `, ${results.exercises.skipped} skipped`;
        }

        if (benchmarksImported) message += "\nBenchmark readings: merged";

        this.showSuccessMessage(message);
      } catch (error) {
        alert(
          "Error importing data: " +
            error.message +
            "\n\nPlease ensure the file is a valid workout tracker backup.",
        );
        console.error("Import error:", error);
      }

      // Reset file input
      event.target.value = "";
    };

    reader.readAsText(file);
  }

  getLastSession(exerciseName) {
    const history = this.getSessionHistory(exerciseName);
    return history.length > 0 ? history[0] : null;
  }

  getSessionHistory(exerciseName) {
    return this.sessions
      .filter((s) => s.exerciseName === exerciseName)
      .sort((a, b) => new Date(b.date) - new Date(a.date));
  }

  formatDate(date) {
    const options = {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    };
    return date.toLocaleDateString("en-US", options);
  }

  // "Sat 5 Dec" in the device's own date order; adds the year when it differs.
  formatDayDate(date) {
    return date.toLocaleDateString(undefined, {
      weekday: "short",
      day: "numeric",
      month: "short",
      year:
        date.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
    });
  }

  formatShortDate(date) {
    return date.toLocaleDateString("en-US", {
      month: "numeric",
      day: "numeric",
    });
  }

  updateCurrentDate() {
    const dateElement = document.getElementById("currentDate");
    const now = new Date();
    const options = {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
    };
    dateElement.textContent = now.toLocaleDateString("en-US", options);
  }

  getQuoteIndexForDate(date = new Date()) {
    if (this.quotes.length === 0) return null;

    const targetKey = this.getLocalDateKey(date);
    const normalizedTarget = new Date(`${targetKey}T00:00:00`);
    const msPerDay = 24 * 60 * 60 * 1000;
    const diffDays = Math.floor(
      (normalizedTarget - this.quoteStartDate) / msPerDay,
    );

    return (
      ((diffDays % this.quotes.length) + this.quotes.length) %
      this.quotes.length
    );
  }

  getDailyQuote() {
    const index = this.getQuoteIndexForDate();
    if (index === null) return null;
    return this.quotes[index];
  }

  renderDailyQuote() {
    const card = document.getElementById("dailyQuoteCard");
    if (!card) return;

    const quoteText = document.getElementById("quoteText");
    const quoteAuthor = document.getElementById("quoteAuthor");
    const quoteDate = document.getElementById("quoteDate");
    const toggle = document.getElementById("quoteToggle");
    const toggleLabel = document.getElementById("quoteToggleLabel");
    const quoteBody = document.getElementById("quoteBody");

    if (!this.quotes.length) {
      card.classList.add("hidden");
      return;
    }

    const quote = this.getDailyQuote();

    if (!quote) {
      card.classList.add("hidden");
      return;
    }

    card.classList.remove("hidden");
    if (quoteBody) {
      quoteBody.classList.remove("hidden");
    }
    quoteText.textContent = `“${quote.text}”`;
    quoteAuthor.textContent = quote.author;

    const today = new Date();
    quoteDate.textContent = today.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    });

    if (toggleLabel && toggle) {
      toggleLabel.textContent = this.dailyQuoteExpanded ? "Hide" : "Show";
      toggle.setAttribute("aria-expanded", this.dailyQuoteExpanded.toString());
    }
  }

  scrollToTop() {
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // ============================================
  // Google Drive Sync
  // ============================================

  _markLocalChange() {
    this.driveLastLocalChange = new Date().toISOString();
    localStorage.setItem("driveLastLocalChange", this.driveLastLocalChange);
    localStorage.removeItem("driveLocalChangeOwner");
    this._driveScheduleAutoSync();
    // Re-render only if the Sync tab is currently visible (avoids churn).
    const syncTab = document.getElementById("syncTab");
    if (syncTab && syncTab.classList.contains("active")) {
      this.renderDriveSyncUI();
    }
  }

  _defaultDeviceName() {
    const ua = navigator.userAgent || "";
    if (/iPhone/i.test(ua)) return "iPhone";
    if (/iPad/i.test(ua)) return "iPad";
    if (/Android/i.test(ua)) return "Android";
    if (/Macintosh/i.test(ua)) return "Mac";
    if (/Windows/i.test(ua)) return "Windows";
    return "Browser";
  }

  // Re-reads the shared sign-in state (drive-auth.js). The token lives in
  // localStorage with its expiry, so it can lapse or be renewed by another tab.
  _driveToken() {
    this.driveAccessToken = DriveAuth.token();
    return this.driveAccessToken;
  }

  _driveAfterAuthChange() {
    this._driveToken();
    clearTimeout(this._driveExpiryTimer);
    const msLeft = DriveAuth.expiresAt() - Date.now() - 60 * 1000;
    if (this.driveAccessToken && msLeft > 0) {
      // Renew (or ask) the moment the hour is up rather than on the next failed sync.
      this._driveExpiryTimer = setTimeout(() => {
        this._driveLastCheck = 0;
        this._driveOnResume();
      }, msLeft + 1000);
    }
    this.renderDriveReminder();
    this.renderDriveSyncUI();
  }

  async driveSignIn(interactive = true) {
    if (!this.driveClientId) {
      if (interactive) this.showSuccessMessage("Enter your Google Client ID first");
      return false;
    }
    if (!(await DriveAuth.waitForGis(interactive ? 10000 : 6000))) {
      if (interactive) {
        this.showSuccessMessage("Google Sign-In unavailable. Check connection");
      }
      return false;
    }
    try {
      await DriveAuth.request(this.driveClientId, { interactive });
    } catch (e) {
      if (interactive) {
        this.showSuccessMessage(
          e.code === "cancelled" ? "Sign-in cancelled" : e.message,
        );
      }
      this._driveAfterAuthChange();
      return false;
    }
    this._driveAfterAuthChange();
    if (interactive) this.showSuccessMessage("Connected to Google Drive");
    await this.driveRefreshRemote();
    this.renderDriveSyncUI();
    return true;
  }

  // A valid token, renewed without a prompt if Google allows it. Silent
  // renewal is tried at most every few minutes: when it fails it usually
  // means Google wants a tap, which the reminder banner asks for.
  async _driveEnsureToken() {
    if (this._driveToken()) return true;
    if (DriveAuth.signedOutByUser()) return false;
    const now = Date.now();
    if (now - (this._driveSilentTriedAt || 0) < 5 * 60 * 1000) return false;
    this._driveSilentTriedAt = now;
    return this.driveSignIn(false);
  }

  driveSignOut() {
    DriveAuth.signOut();
    this.driveRemoteInfo = null;
    this._driveAfterAuthChange();
  }

  async _driveRequest(url, options = {}) {
    if (!this._driveToken()) {
      this.renderDriveReminder();
      throw new Error("Not signed in to Google Drive");
    }
    const resp = await fetch(url, {
      ...options,
      headers: {
        Authorization: `Bearer ${this.driveAccessToken}`,
        ...(options.headers || {}),
      },
    });
    if (resp.status === 401) {
      DriveAuth.clear();
      this._driveAfterAuthChange();
      throw new Error("Session expired. Sign in again.");
    }
    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      throw new Error(`Drive API error (${resp.status}) ${text.slice(0, 200)}`);
    }
    return resp;
  }

  async driveFindFile() {
    const name = this.DRIVE_FILE_NAME;
    const q = encodeURIComponent(`name='${name}' and trashed=false`);
    const resp = await this._driveRequest(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,modifiedTime,size,appProperties)&spaces=drive`,
    );
    const data = await resp.json();
    const f = data.files?.[0];
    return f
      ? {
          id: f.id,
          modifiedTime: f.modifiedTime,
          size: f.size,
          appProperties: f.appProperties || {},
        }
      : null;
  }

  // strict: throw instead of reporting "no file". Anything that writes must
  // use it, or a failed lookup would look like an empty Drive and a second
  // copy of the sync file would be created.
  async driveRefreshRemote({ strict = false } = {}) {
    if (!this.driveAccessToken) return null;
    try {
      this.driveRemoteInfo = await this.driveFindFile();
    } catch (e) {
      console.error("driveRefreshRemote:", e);
      this.driveRemoteInfo = null;
      if (strict) throw e;
    }
    return this.driveRemoteInfo;
  }

  _buildSyncPayload() {
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      deviceId: this.driveDeviceId,
      deviceName: this.driveDeviceName || this._defaultDeviceName(),
      data: {
        workouts: this.workouts,
        workoutCollections: this.collections,
        exerciseLibrary: this.exerciseLibrary,
        workoutSessions: this.sessions,
        workoutHistory: this.workoutHistory,
        activeSessionDrafts: this.activeSessionDrafts,
        maintenanceLog: this._readMaintenanceLog(),
        userName: localStorage.getItem("userName") || "",
        theme: localStorage.getItem("theme") || "dark",
      },
    };
  }

  // Benchmark measurements and check-ins. The insights page owns this data
  // (see benchmark-data.js); the tracker only carries it through sync,
  // export and import.
  _readMaintenanceLog() {
    try {
      return JSON.parse(localStorage.getItem("maintenanceLog") || "null");
    } catch (_) {
      return null;
    }
  }

  // Returns true when there was something to merge in.
  _mergeMaintenanceLog(incoming) {
    if (
      !incoming ||
      typeof incoming !== "object" ||
      typeof BenchmarkData === "undefined"
    ) {
      return false;
    }
    localStorage.setItem(
      "maintenanceLog",
      JSON.stringify(
        BenchmarkData.mergeLogs(this._readMaintenanceLog(), incoming),
      ),
    );
    this._markLocalChange();
    return true;
  }

  _describePayload(p) {
    const d = p?.data || {};
    const sets = (d.workoutSessions || []).reduce(
      (n, s) => n + (s.sets?.length || 0),
      0,
    );
    return `${(d.workouts || []).length}w · ${(d.exerciseLibrary || []).length}ex · ${(d.workoutSessions || []).length}s (${sets} sets) · ${(d.workoutHistory || []).length}h`;
  }

  _applySyncPayload(payload) {
    const d = payload?.data || payload?.payload || {};
    if (Array.isArray(d.workouts)) {
      this.workouts = d.workouts;
      localStorage.setItem("workouts", JSON.stringify(this.workouts));
    }
    if (Array.isArray(d.workoutCollections)) {
      this.collections = d.workoutCollections;
      localStorage.setItem("workoutCollections", JSON.stringify(this.collections));
    }
    if (Array.isArray(d.exerciseLibrary)) {
      this.exerciseLibrary = d.exerciseLibrary;
      localStorage.setItem(
        "exerciseLibrary",
        JSON.stringify(this.exerciseLibrary),
      );
    }
    if (Array.isArray(d.workoutSessions)) {
      this.sessions = d.workoutSessions;
      localStorage.setItem("workoutSessions", JSON.stringify(this.sessions));
    }
    if (Array.isArray(d.workoutHistory)) {
      this.workoutHistory = d.workoutHistory;
      this.workoutHistory.sort(
        (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
      );
      localStorage.setItem(
        "workoutHistory",
        JSON.stringify(this.workoutHistory),
      );
    }
    if (d.activeSessionDrafts && typeof d.activeSessionDrafts === "object") {
      this.activeSessionDrafts = d.activeSessionDrafts;
      localStorage.setItem(
        "activeSessionDrafts",
        JSON.stringify(this.activeSessionDrafts),
      );
    }
    // Absent in files written by older versions: keep what this device has.
    if (d.maintenanceLog && typeof d.maintenanceLog === "object") {
      localStorage.setItem("maintenanceLog", JSON.stringify(d.maintenanceLog));
    }
    if (typeof d.userName === "string" && d.userName) {
      localStorage.setItem("userName", d.userName);
      this.loadUserName();
    }
    if (payload.deviceName) {
      this.driveLastRemoteDevice = payload.deviceName;
      localStorage.setItem("driveLastRemoteDevice", payload.deviceName);
    }
  }

  _mergePayload(remote) {
    const local = this._buildSyncPayload();
    const rd = remote?.data || remote?.payload || {};
    const ld = local.data;

    const pickNewer = (a, b) => {
      const aT = new Date(a.updatedAt || a.date || a.exportedAt || 0).getTime();
      const bT = new Date(b.updatedAt || b.date || b.exportedAt || 0).getTime();
      if (bT > aT) return b;
      if (aT > bT) return a;
      // Tie-breaker: prefer the larger/more detailed record
      const aSize =
        (a.sets?.length || 0) +
        (a.exercises?.length || 0) +
        (Object.keys(a).length || 0);
      const bSize =
        (b.sets?.length || 0) +
        (b.exercises?.length || 0) +
        (Object.keys(b).length || 0);
      return bSize > aSize ? b : a;
    };

    const mergeById = (a = [], b = [], keyFn) => {
      const map = new Map();
      [...(a || []), ...(b || [])].forEach((item) => {
        if (!item) return;
        const k = keyFn(item);
        if (k == null || k === "") return;
        const existing = map.get(k);
        map.set(k, existing ? pickNewer(existing, item) : item);
      });
      return Array.from(map.values());
    };

    const merged = {
      workouts: mergeById(ld.workouts, rd.workouts, (w) => w.id),
      workoutCollections: mergeById(ld.workoutCollections, rd.workoutCollections, (c) => c.id),
      exerciseLibrary: mergeById(ld.exerciseLibrary, rd.exerciseLibrary, (e) =>
        (e.name || "").toLowerCase(),
      ),
      workoutSessions: mergeById(
        ld.workoutSessions,
        rd.workoutSessions,
        (s) =>
          `${s.date || ""}|${s.workoutId || ""}|${(s.exerciseName || "").toLowerCase()}`,
      ),
      workoutHistory: mergeById(
        ld.workoutHistory,
        rd.workoutHistory,
        (h) => h.id || `${h.date}|${h.workoutId || ""}`,
      ),
      activeSessionDrafts: {
        ...(rd.activeSessionDrafts || {}),
        ...(ld.activeSessionDrafts || {}),
      },
      maintenanceLog:
        typeof BenchmarkData !== "undefined" &&
        (ld.maintenanceLog || rd.maintenanceLog)
          ? BenchmarkData.mergeLogs(ld.maintenanceLog, rd.maintenanceLog)
          : ld.maintenanceLog || rd.maintenanceLog || null,
      userName: ld.userName || rd.userName || "",
      theme: ld.theme || rd.theme || "dark",
    };

    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      deviceId: this.driveDeviceId,
      deviceName: this.driveDeviceName || this._defaultDeviceName(),
      data: merged,
    };
  }

  async _driveUpdateFile(fileId, body, payload) {
    await this._driveRequest(
      `https://www.googleapis.com/upload/drive/v3/files/${fileId}?uploadType=media`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body,
      },
    );
    await this._driveRequest(
      `https://www.googleapis.com/drive/v3/files/${fileId}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          appProperties: {
            deviceId: this.driveDeviceId,
            deviceName: payload.deviceName,
            exportedAt: payload.exportedAt,
          },
        }),
      },
    );
  }

  async _driveCreateFile(body, payload) {
    const metadata = {
      name: this.DRIVE_FILE_NAME,
      mimeType: "application/json",
      appProperties: {
        deviceId: this.driveDeviceId,
        deviceName: payload.deviceName,
        exportedAt: payload.exportedAt,
      },
    };
    const boundary = "wt-boundary-" + Date.now();
    const multipartBody = [
      `--${boundary}`,
      "Content-Type: application/json; charset=UTF-8",
      "",
      JSON.stringify(metadata),
      `--${boundary}`,
      "Content-Type: application/json",
      "",
      body,
      `--${boundary}--`,
    ].join("\r\n");

    await this._driveRequest(
      `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart`,
      {
        method: "POST",
        headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
        body: multipartBody,
      },
    );
  }

  async drivePush({ skipConflictCheck = false, quiet = false } = {}) {
    if (this.driveIsBusy) return { ok: false, busy: true };
    this.driveIsBusy = true;
    this._driveStatus("Uploading to Drive…", "syncing");
    try {
      await this.driveRefreshRemote({ strict: true });

      if (!skipConflictCheck && this.driveRemoteInfo && this._driveLastSyncTime()) {
        const remoteT = new Date(this.driveRemoteInfo.modifiedTime).getTime();
        const pushT = this._driveLastSyncTime();
        const remoteDevice = this.driveRemoteInfo.appProperties?.deviceId;
        if (remoteT > pushT + 2000 && remoteDevice !== this.driveDeviceId) {
          this._driveStatus(
            "Drive has newer changes from another device. Use Merge or Pull.",
            "error",
          );
          this.driveIsBusy = false;
          this.renderDriveSyncUI();
          return { ok: false, conflict: true };
        }
      }

      const payload = this._buildSyncPayload();
      const jsonData = JSON.stringify(payload);
      const sentChange = localStorage.getItem("driveLastLocalChange") || "";

      if (this.driveRemoteInfo) {
        await this._driveUpdateFile(this.driveRemoteInfo.id, jsonData, payload);
      } else {
        await this._driveCreateFile(jsonData, payload);
      }

      const now = new Date().toISOString();
      this.driveLastPush = now;
      localStorage.setItem("driveLastPush", now);
      this._driveChangesSent(sentChange);
      await this.driveRefreshRemote();
      this._driveStatus(`Pushed · ${this._describePayload(payload)}`, "success");
      this._publishTrainerReport();
      return { ok: true };
    } catch (e) {
      console.error("drivePush:", e);
      this._driveStatus("Push failed: " + e.message, "error");
      if (!quiet) this.showSuccessMessage("Drive push failed: " + e.message);
      return { ok: false };
    } finally {
      this.driveIsBusy = false;
      this.renderDriveSyncUI();
    }
  }

  async drivePull({ confirm: askConfirm = true, quiet = false } = {}) {
    if (this.driveIsBusy) return { ok: false, busy: true };
    this.driveIsBusy = true;
    this._driveStatus("Downloading from Drive…", "syncing");
    try {
      await this.driveRefreshRemote({ strict: true });
      if (!this.driveRemoteInfo) {
        this._driveStatus("No backup on Drive yet", "");
        return { ok: false, empty: true };
      }
      if (askConfirm) {
        const localSetCount = this.sessions.reduce(
          (n, s) => n + (s.sets?.length || 0),
          0,
        );
        if (
          !confirm(
            `Replace this device's data with the Drive version?\n\nLocal: ${this.workouts.length} workouts, ${this.sessions.length} sessions (${localSetCount} sets), ${this.workoutHistory.length} history entries.\n\nThis cannot be undone.`,
          )
        ) {
          this._driveStatus("Pull cancelled", "");
          return { ok: false, cancelled: true };
        }
      }
      const changeBefore = localStorage.getItem("driveLastLocalChange") || "";
      const resp = await this._driveRequest(
        `https://www.googleapis.com/drive/v3/files/${this.driveRemoteInfo.id}?alt=media`,
      );
      const payload = await resp.json();
      const now = new Date().toISOString();
      if (askConfirm) {
        // The user agreed to replace everything here with Drive's version.
        this._applySyncPayload(payload);
        this._driveChangesSent(localStorage.getItem("driveLastLocalChange") || "");
      } else if ((localStorage.getItem("driveLastLocalChange") || "") !== changeBefore) {
        // Something was saved during the download: combine, then upload.
        this._applySyncPayload(this._mergePayload(payload));
        this._markLocalChange();
      } else {
        const kept = this._keepUnsyncedRecords(payload);
        this._applySyncPayload(payload);
        if (kept) this._markLocalChange();
        else this._driveChangesSent(changeBefore);
      }
      this.driveLastPull = now;
      localStorage.setItem("driveLastPull", now);
      this._driveStatus(`Pulled · ${this._describePayload(payload)}`, "success");
      this.showSuccessMessage("Pulled latest from Google Drive");
      this._rerenderAllAfterSync();
      return { ok: true };
    } catch (e) {
      console.error("drivePull:", e);
      this._driveStatus("Pull failed: " + e.message, "error");
      if (!quiet) this.showSuccessMessage("Drive pull failed: " + e.message);
      return { ok: false };
    } finally {
      this.driveIsBusy = false;
      this.renderDriveSyncUI();
    }
  }

  async driveMerge({ quiet = false } = {}) {
    if (this.driveIsBusy) return { ok: false, busy: true };
    this.driveIsBusy = true;
    this._driveStatus("Merging local + Drive…", "syncing");
    try {
      await this.driveRefreshRemote({ strict: true });
      if (!this.driveRemoteInfo) {
        this.driveIsBusy = false;
        return this.drivePush({ skipConflictCheck: true, quiet });
      }
      const resp = await this._driveRequest(
        `https://www.googleapis.com/drive/v3/files/${this.driveRemoteInfo.id}?alt=media`,
      );
      const remote = await resp.json();
      const merged = this._mergePayload(remote);
      this._applySyncPayload(merged);
      this.driveIsBusy = false;
      const pushed = await this.drivePush({ skipConflictCheck: true, quiet });
      if (pushed.ok) {
        this._rerenderAllAfterSync();
        this.showSuccessMessage("Merged local + Drive");
      }
      return pushed;
    } catch (e) {
      console.error("driveMerge:", e);
      this._driveStatus("Merge failed: " + e.message, "error");
      if (!quiet) this.showSuccessMessage("Drive merge failed: " + e.message);
      this.driveIsBusy = false;
      this.renderDriveSyncUI();
      return { ok: false };
    }
  }

  // Clears the "waiting to sync" flag, unless something was saved after the
  // copy that was sent: that change isn't on Drive yet. Clearing it anyway
  // made the next pull replace it (a finished workout was lost that way).
  _driveChangesSent(sentChange) {
    const current = localStorage.getItem("driveLastLocalChange") || "";
    if (current !== sentChange) {
      this.driveLastLocalChange = current;
      this._driveScheduleAutoSync();
      return;
    }
    this.driveLastLocalChange = "";
    localStorage.setItem("driveLastLocalChange", "");
  }

  // An automatic pull never discards logged sets or finished workouts. Adds
  // the ones only this device has to `payload`, and returns how many. Records
  // of a workout or exercise that was deleted on the other device still go.
  _keepUnsyncedRecords(payload) {
    const d = payload?.data || payload?.payload;
    if (!d) return 0;
    const ids = (list) => new Set((list || []).map((item) => item.id));
    const names = (list) => new Set((list || []).map((item) => (item.name || "").toLowerCase()));
    const workoutsHere = ids(this.workouts);
    const workoutsThere = ids(d.workouts);
    const exercisesHere = names(this.exerciseLibrary);
    const exercisesThere = names(d.exerciseLibrary);
    const workoutGone = (id) =>
      Array.isArray(d.workouts) && workoutsHere.has(id) && !workoutsThere.has(id);
    const exerciseGone = (name) =>
      Array.isArray(d.exerciseLibrary) && exercisesHere.has(name) && !exercisesThere.has(name);

    if (d.maintenanceLog && typeof BenchmarkData !== "undefined") {
      d.maintenanceLog = BenchmarkData.mergeLogs(this._readMaintenanceLog(), d.maintenanceLog);
    }

    let kept = 0;
    if (Array.isArray(d.workoutSessions)) {
      const key = (s) => `${s.date}|${s.workoutId || ""}|${(s.exerciseName || "").toLowerCase()}`;
      // The id as well, because renaming an exercise changes the key.
      const idKey = (s) => `${s.id}|${s.date}`;
      const there = new Set(d.workoutSessions.flatMap((s) => [key(s), idKey(s)]));
      const extra = this.sessions.filter((s) =>
        !there.has(key(s)) && !(s.id && there.has(idKey(s))) &&
        !workoutGone(s.workoutId) && !exerciseGone((s.exerciseName || "").toLowerCase()));
      d.workoutSessions = [...d.workoutSessions, ...extra];
      kept += extra.length;
    }
    if (Array.isArray(d.workoutHistory)) {
      // One finish per workout per day: finishing again replaces it.
      const key = (h) => `${h.workoutId}|${this.getLocalDateKey(new Date(h.date))}`;
      const there = new Set(d.workoutHistory.map(key));
      const extra = this.workoutHistory.filter((h) => !there.has(key(h)) && !workoutGone(h.workoutId));
      d.workoutHistory = [...d.workoutHistory, ...extra];
      kept += extra.length;
    }
    return kept;
  }

  // When this device last matched Drive, by pushing to it or pulling from it.
  _driveLastSyncTime() {
    return Math.max(
      Date.parse(this.driveLastPush || "") || 0,
      Date.parse(this.driveLastPull || "") || 0,
    );
  }

  computeSyncState() {
    if (!this.driveClientId)
      return { kind: "unconfigured", label: "Set up Google Drive" };
    if (!this.driveAccessToken)
      return { kind: "signed-out", label: "Sign in to Google" };
    if (!this.driveRemoteInfo)
      return {
        kind: "first-push",
        label: "Back up to Drive",
        primary: "push",
      };

    const localChanged = !!this.driveLastLocalChange;
    const remoteModT = new Date(this.driveRemoteInfo.modifiedTime).getTime();
    const lastPushT = this._driveLastSyncTime();
    const remoteDevice = this.driveRemoteInfo.appProperties?.deviceId;
    const remoteChanged =
      remoteDevice !== this.driveDeviceId && remoteModT > lastPushT + 2000;

    if (!localChanged && !remoteChanged)
      return { kind: "synced", label: "Up to date", primary: null };
    if (localChanged && !remoteChanged)
      return { kind: "push", label: "Push to Drive", primary: "push" };
    if (!localChanged && remoteChanged)
      return { kind: "pull", label: "Pull from Drive", primary: "pull" };
    return { kind: "conflict", label: "Merge local + Drive", primary: "merge" };
  }

  async runSmartSync() {
    const s = this.computeSyncState();
    if (s.kind === "unconfigured") {
      this.showSuccessMessage("Enter your Google Client ID first");
      return;
    }
    if (s.kind === "signed-out") {
      const ok = await this.driveSignIn(true);
      if (ok) {
        // After sign-in we know the state. If nothing remote, push; if remote is newer with no local change, pull.
        const after = this.computeSyncState();
        if (after.primary === "push") await this.drivePush();
        else if (after.primary === "pull") await this.drivePull({ confirm: false });
      }
      return;
    }
    if (s.kind === "synced") return;
    if (s.primary === "push") {
      const r = await this.drivePush();
      if (r?.conflict) {
        // state updated by drivePush, user will see conflict CTA
      }
    } else if (s.primary === "pull") {
      await this.drivePull({ confirm: false });
    } else if (s.primary === "merge") {
      await this.driveMerge();
    }
  }

  _driveAutoOpenInit() {
    window.addEventListener("online", () => this._driveOnResume());
    // The insights page (or another tab) signs in, signs out and logs
    // benchmark readings through the same localStorage keys.
    window.addEventListener("storage", (event) => {
      if (event.key === DriveAuth.TOKEN_KEY) {
        this._driveAfterAuthChange();
      } else if (event.key === "driveLastLocalChange") {
        this.driveLastLocalChange = event.newValue || "";
        if (this.driveLastLocalChange) this._driveScheduleAutoSync(8000);
        this.renderDriveReminder();
      } else if (event.key === "driveLastPush") {
        this.driveLastPush = event.newValue || "";
      }
    });
    document
      .getElementById("driveReminderSignIn")
      ?.addEventListener("click", async () => {
        if (await this.driveSignIn(true)) this._driveAutoSyncNow();
      });
    document
      .getElementById("driveReminderDismiss")
      ?.addEventListener("click", () => {
        this._driveReminderDismissed = true;
        this.renderDriveReminder();
      });
    this._driveAfterAuthChange();
    return this._driveAutoSyncNow();
  }

  _driveAutoEnabled() {
    return !!this.driveClientId && (this.driveAutoSync || this.driveAutoPull);
  }

  // Called on every local change; waits for a pause so a run of edits
  // (logging several sets) becomes one upload.
  _driveScheduleAutoSync(delay = 4000) {
    if (!this.driveClientId || !this.driveAutoSync) return;
    clearTimeout(this._driveAutoTimer);
    this._driveAutoTimer = setTimeout(() => this._driveAutoSyncNow(), delay);
  }

  // Coming back to the app: pick up what other devices pushed, and check
  // the sign-in is still good.
  _driveOnResume() {
    if (document.hidden || !this.driveClientId) return;
    this.driveLastLocalChange =
      localStorage.getItem("driveLastLocalChange") || "";
    if (Date.now() - (this._driveLastCheck || 0) > 60 * 1000) {
      this._driveAutoSyncNow();
    } else {
      this._driveAfterAuthChange();
    }
  }

  async _driveAutoSyncNow() {
    clearTimeout(this._driveAutoTimer);
    this._driveAutoTimer = null;
    if (!this._driveAutoEnabled() || navigator.onLine === false) {
      this.renderDriveReminder();
      return;
    }
    if (this.driveIsBusy) {
      this._driveScheduleAutoSync(3000);
      return;
    }
    if (!(await this._driveEnsureToken())) {
      this.renderDriveReminder();
      return;
    }
    try {
      await this.driveRefreshRemote({ strict: true });
      this._driveLastCheck = Date.now();
      const state = this.computeSyncState();
      if (this.driveAutoSync && state.kind === "push") {
        await this.drivePush({ quiet: true });
      } else if (
        this.driveAutoSync &&
        state.kind === "first-push" &&
        this.driveLastLocalChange
      ) {
        await this.drivePush({ quiet: true });
      } else if (this.driveAutoSync && state.kind === "conflict") {
        await this.driveMerge({ quiet: true });
      } else if (this.driveAutoPull && state.kind === "pull") {
        await this.drivePull({ confirm: false, quiet: true });
      }
      this._publishTrainerReport();
    } catch (e) {
      console.error("drive auto-sync:", e);
    }
    this.renderDriveSyncUI();
    this.renderDriveReminder();
  }

  // The trainer's link (made on the insights page) follows each sync. It is a
  // copy: if this fails, the sync itself is unaffected and the next one retries.
  _publishTrainerReport() {
    if (typeof ShareDrive === "undefined" || !ShareDrive.isOn()) return;
    ShareDrive.publish(this._driveToken()).catch((e) => console.warn("trainer report:", e.message));
  }

  // One line above the current screen when Drive is set up but Google needs
  // a tap before syncing can carry on.
  renderDriveReminder() {
    const el = document.getElementById("driveReminder");
    if (!el) return;
    const show =
      this._driveAutoEnabled() &&
      !this._driveToken() &&
      !DriveAuth.signedOutByUser() &&
      !this._driveReminderDismissed &&
      !!this._driveSilentTriedAt &&
      navigator.onLine !== false;
    el.classList.toggle("hidden", !show);
    if (!show) return;
    const text = document.getElementById("driveReminderText");
    if (text) {
      text.textContent = this.driveLastLocalChange
        ? "Google Drive is signed out. Changes on this device are waiting to sync."
        : "Google Drive is signed out. Sign in to keep your devices in sync.";
    }
  }

  _driveStatus(msg, cls) {
    const el = document.getElementById("driveSyncStatus");
    if (!el) return;
    el.textContent = msg || "";
    el.className = "sync-status" + (cls ? " " + cls : "");
  }

  _rerenderAllAfterSync() {
    try {
      // Drop the userModifiedExercises flag on every draft so a subsequent
      // open of any workout rebuilds its exercise list from the freshly
      // pulled/merged template. Without this, edits made on another device
      // (reorders, removed exercises) would be masked by the local draft
      // that this device still remembers.
      this._resetSessionDraftFlags();
      this.renderWorkoutList();
      this.renderActivityOverview();
      this.renderWorkoutOverview();
      const mgmt = document.getElementById("managementView");
      if (mgmt && !mgmt.classList.contains("hidden")) {
        if (typeof this.renderExerciseLibrary === "function") {
          this.renderExerciseLibrary();
        }
        if (typeof this.renderWorkoutManager === "function") {
          this.renderWorkoutManager();
        }
      }
    } catch (e) {
      console.error("_rerenderAllAfterSync:", e);
    }
  }

  _resetSessionDraftFlags() {
    if (!this.activeSessionDrafts) return;
    let changed = false;
    Object.values(this.activeSessionDrafts).forEach((draft) => {
      if (draft?.userModifiedExercises) {
        draft.userModifiedExercises = false;
        changed = true;
      }
    });
    if (changed) this.saveActiveSessionDrafts();
  }

  _relTime(iso) {
    if (!iso) return "—";
    const t = new Date(iso).getTime();
    if (!t || Number.isNaN(t)) return "—";
    const diff = Date.now() - t;
    if (diff < 45_000) return "just now";
    const m = Math.round(diff / 60000);
    if (m < 60) return `${m}m ago`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h}h ago`;
    const d = Math.round(h / 24);
    return `${d}d ago`;
  }

  _formatSize(bytes) {
    const n = parseInt(bytes, 10);
    if (!n || Number.isNaN(n)) return "—";
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / 1024 / 1024).toFixed(2)} MB`;
  }

  renderDriveSyncUI() {
    const section = document.getElementById("driveSyncSection");
    if (!section) return;

    const originHint = document.getElementById("driveOriginHint");
    if (originHint) originHint.textContent = window.location.origin;

    const clientIdInput = document.getElementById("driveClientIdInput");
    if (clientIdInput && document.activeElement !== clientIdInput)
      clientIdInput.value = this.driveClientId;
    const deviceNameInput = document.getElementById("driveDeviceNameInput");
    if (deviceNameInput && document.activeElement !== deviceNameInput)
      deviceNameInput.value = this.driveDeviceName;

    const signInBtn = document.getElementById("driveSignInBtn");
    const signOutBtn = document.getElementById("driveSignOutBtn");
    const statusCard = document.getElementById("driveStatusCard");
    const badge = document.getElementById("driveSyncBadge");
    const autoSync = document.getElementById("driveAutoSync");
    const autoPull = document.getElementById("driveAutoPull");
    if (autoSync) autoSync.checked = this.driveAutoSync;
    if (autoPull) autoPull.checked = this.driveAutoPull;

    const state = this.computeSyncState();
    if (badge) {
      badge.textContent =
        {
          unconfigured: "Not connected",
          "signed-out": "Signed out",
          "first-push": "Ready · no backup yet",
          synced: "Up to date",
          push: "Local changes pending",
          pull: "Drive has new data",
          conflict: "Diverged, needs merge",
        }[state.kind] || "";
      badge.dataset.state = state.kind;
    }

    if (!this.driveClientId) {
      if (signInBtn) signInBtn.classList.add("hidden");
      if (signOutBtn) signOutBtn.classList.add("hidden");
      if (statusCard) statusCard.classList.add("hidden");
      return;
    }
    if (signInBtn) signInBtn.classList.toggle("hidden", !!this.driveAccessToken);
    if (signOutBtn)
      signOutBtn.classList.toggle("hidden", !this.driveAccessToken);
    if (statusCard)
      statusCard.classList.toggle("hidden", !this.driveAccessToken);

    if (!this.driveAccessToken) return;

    const localSets = this.sessions.reduce(
      (n, s) => n + (s.sets?.length || 0),
      0,
    );
    const localCountsEl = document.getElementById("driveLocalCounts");
    if (localCountsEl)
      localCountsEl.textContent = `${this.workouts.length} workouts · ${this.exerciseLibrary.length} exercises · ${this.sessions.length} sessions (${localSets} sets) · ${this.workoutHistory.length} history`;

    const localChangedEl = document.getElementById("driveLocalChanged");
    if (localChangedEl) {
      if (this.driveLastLocalChange) {
        localChangedEl.textContent = `Unsynced changes · edited ${this._relTime(this.driveLastLocalChange)}`;
      } else if (this.driveLastPush) {
        localChangedEl.textContent = `Last pushed ${this._relTime(this.driveLastPush)}`;
      } else {
        localChangedEl.textContent = "No changes pushed yet";
      }
    }

    const remoteEl = document.getElementById("driveRemoteCounts");
    const remoteChangedEl = document.getElementById("driveRemoteChanged");
    if (this.driveRemoteInfo) {
      if (remoteEl)
        remoteEl.textContent = `${this.DRIVE_FILE_NAME} · ${this._formatSize(this.driveRemoteInfo.size)}`;
      if (remoteChangedEl) {
        const who =
          this.driveRemoteInfo.appProperties?.deviceName ||
          this.driveLastRemoteDevice ||
          "another device";
        const isMe =
          this.driveRemoteInfo.appProperties?.deviceId === this.driveDeviceId;
        remoteChangedEl.textContent = `Updated ${this._relTime(this.driveRemoteInfo.modifiedTime)} · from ${isMe ? "this device" : who}`;
      }
    } else {
      if (remoteEl) remoteEl.textContent = "No file on Drive yet";
      if (remoteChangedEl) remoteChangedEl.textContent = "Push to create it";
    }

    const stateLine = document.getElementById("driveSyncStateLine");
    if (stateLine) {
      stateLine.dataset.state = state.kind;
      stateLine.textContent =
        {
          "first-push":
            "Ready for your first backup. Sync will upload this device to Drive.",
          synced:
            "Everything matches Drive. No sync needed right now.",
          push:
            "This device has unsynced changes. Sync will push them to Drive.",
          pull:
            "Drive has newer changes from another device. Sync will pull them in.",
          conflict:
            "Both this device and Drive have changes. Sync will merge them. Nothing is lost.",
        }[state.kind] || "";
    }

    const smartBtn = document.getElementById("driveSmartSyncBtn");
    if (smartBtn) {
      smartBtn.textContent =
        state.kind === "synced" ? "Up to date" : state.label;
      smartBtn.disabled = state.kind === "synced" || this.driveIsBusy;
      smartBtn.dataset.state = state.kind;
    }
  }

  setupDriveSyncListeners() {
    const clientInput = document.getElementById("driveClientIdInput");
    if (clientInput) {
      clientInput.addEventListener("change", () => {
        this.driveClientId = (clientInput.value || "").trim();
        localStorage.setItem("driveClientId", this.driveClientId);
        DriveAuth.clear();
        this.driveRemoteInfo = null;
        this._driveAfterAuthChange();
      });
    }

    const deviceInput = document.getElementById("driveDeviceNameInput");
    if (deviceInput) {
      deviceInput.addEventListener("change", () => {
        this.driveDeviceName = (deviceInput.value || "").trim();
        localStorage.setItem("driveDeviceName", this.driveDeviceName);
        this.renderDriveSyncUI();
      });
    }

    document
      .getElementById("driveSignInBtn")
      ?.addEventListener("click", () => this.driveSignIn(true));
    document
      .getElementById("driveSignOutBtn")
      ?.addEventListener("click", () => this.driveSignOut());
    document
      .getElementById("driveSmartSyncBtn")
      ?.addEventListener("click", () => this.runSmartSync());
    document
      .getElementById("driveRefreshBtn")
      ?.addEventListener("click", async () => {
        if (!this.driveAccessToken) return;
        this._driveStatus("Checking Drive…", "syncing");
        await this.driveRefreshRemote();
        this._driveStatus("", "");
        this.renderDriveSyncUI();
      });
    document
      .getElementById("drivePushBtn")
      ?.addEventListener("click", async () => {
        const state = this.computeSyncState();
        if (state.kind === "conflict") {
          const ok = confirm(
            "Drive has newer changes from another device.\n\nPush anyway? This will overwrite the Drive copy with your local data.",
          );
          if (!ok) return;
          await this.drivePush({ skipConflictCheck: true });
        } else {
          await this.drivePush();
        }
      });
    document
      .getElementById("drivePullBtn")
      ?.addEventListener("click", () => this.drivePull({ confirm: true }));
    document
      .getElementById("driveMergeBtn")
      ?.addEventListener("click", () => this.driveMerge());

    const autoSync = document.getElementById("driveAutoSync");
    if (autoSync) {
      autoSync.addEventListener("change", () => {
        this.driveAutoSync = autoSync.checked;
        localStorage.setItem(
          "driveAutoSync",
          JSON.stringify(this.driveAutoSync),
        );
        if (this.driveAutoSync) this._driveAutoSyncNow();
        else this.renderDriveReminder();
      });
    }
    const autoPull = document.getElementById("driveAutoPull");
    if (autoPull) {
      autoPull.addEventListener("change", () => {
        this.driveAutoPull = autoPull.checked;
        localStorage.setItem(
          "driveAutoPull",
          JSON.stringify(this.driveAutoPull),
        );
        this.renderDriveReminder();
      });
    }
  }

  // ============================================
  // Google Sheets Sync
  // ============================================

  saveGoogleSheetsUrl(url) {
    this.googleSheetsUrl = (url || "").trim();
    localStorage.setItem("googleSheetsUrl", this.googleSheetsUrl);
  }

  saveGoogleSheetsAutoSync(enabled) {
    this.googleSheetsAutoSync = !!enabled;
    localStorage.setItem(
      "googleSheetsAutoSync",
      JSON.stringify(this.googleSheetsAutoSync),
    );
  }

  /**
   * Flatten sessions into individual set rows for the spreadsheet.
   * Each row: [date, workout, exercise, muscle_group, setNum, reps, kg]
   */
  _sessionsToSetRows(sessions) {
    const rows = [];
    sessions.forEach((s) => {
      const sets = s.sets || [];
      sets.forEach((set, i) => {
        rows.push([
          s.date || "",
          s.workoutName || "",
          s.exerciseName || "",
          s.muscleGroup || "",
          i + 1,
          set.reps || 0,
          set.weight_kg || 0,
        ]);
      });
    });
    return rows;
  }

  /**
   * GET helper with timeout. Sends rows as a JSON query param.
   * Google Apps Script redirects POST→GET (dropping the body),
   * so we must use GET with query params.
   */
  async _getFromSheets(action, rows, timeoutMs = 90000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    const encoded = encodeURIComponent(JSON.stringify(rows));
    const url = `${this.googleSheetsUrl}?action=${action}&rows=${encoded}`;

    try {
      const resp = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      const text = await resp.text();
      try {
        return JSON.parse(text);
      } catch (_) {
        console.error("Sheets non-JSON response:", text.substring(0, 300));
        throw new Error("Non-JSON response (status " + resp.status + ")");
      }
    } catch (err) {
      clearTimeout(timer);
      if (err.name === "AbortError") {
        throw new Error("Request timed out after " + timeoutMs / 1000 + "s");
      }
      throw err;
    }
  }

  /** Test the connection to the deployed Apps Script web app */
  async testSheetsConnection() {
    if (!this.googleSheetsUrl) {
      this.showSuccessMessage("Please enter your Apps Script URL first");
      return false;
    }

    try {
      const url = `${this.googleSheetsUrl}?action=ping`;
      const resp = await fetch(url);
      const data = await resp.json();
      if (data.ok) {
        this.showSuccessMessage("Connected to Google Sheets");
        return true;
      } else {
        this.showSuccessMessage(
          "Connection failed: " + (data.error || "Unknown"),
        );
        return false;
      }
    } catch (err) {
      if (err.message === "Failed to fetch" || err.message === "Load failed") {
        this.showSuccessMessage(
          'Connection blocked. Check Apps Script is deployed with access set to "Anyone".',
        );
      } else {
        this.showSuccessMessage("Connection error: " + err.message);
      }
      return false;
    }
  }

  /**
   * Sync a single completed workout's sets to Google Sheets.
   * Called automatically after finishing a workout when auto-sync is on.
   */
  async syncWorkoutToSheets(summary, sessions) {
    if (!this.googleSheetsUrl || this.sheetsIsSyncing) return;
    this.sheetsIsSyncing = true;

    try {
      const rows = this._sessionsToSetRows(sessions);
      if (rows.length === 0) return;

      const data = await this._getFromSheets("log", rows);

      if (data.ok) {
        this.showSuccessMessage(
          `Synced ${data.rows_written} sets to Google Sheets`,
        );
      } else {
        console.error("Sheets sync error:", data.error);
        this.showSuccessMessage("Sheets sync failed: " + data.error);
      }
    } catch (err) {
      console.error("Sheets sync error:", err);
      this.showSuccessMessage("Sheets sync error: " + err.message);
    } finally {
      this.sheetsIsSyncing = false;
    }
  }

  /**
   * Bulk-sync ALL sessions to Google Sheets.
   * Clears the sheet first, then writes everything in chunks via GET.
   * Each chunk sends ~15 set-rows to stay within URL length limits.
   */
  async bulkSyncToSheets() {
    if (!this.googleSheetsUrl) {
      this.showSuccessMessage("Set your Apps Script URL first");
      return;
    }

    if (this.sheetsIsSyncing) {
      this.showSuccessMessage("Sync already in progress…");
      return;
    }

    this.sheetsIsSyncing = true;
    const statusEl = document.getElementById("syncStatus");
    const updateStatus = (msg, cls) => {
      if (statusEl) {
        statusEl.textContent = msg;
        statusEl.className = "sync-status" + (cls ? " " + cls : "");
      }
    };

    updateStatus("Preparing sync…", "syncing");

    try {
      // Flatten all sessions into individual set rows
      const allRows = this._sessionsToSetRows(this.sessions);
      const totalRows = allRows.length;

      if (totalRows === 0) {
        updateStatus("No session data to sync.", "");
        this.showSuccessMessage("Nothing to sync. No sessions found");
        return;
      }

      const CHUNK = 15;
      const totalChunks = Math.ceil(totalRows / CHUNK);
      let written = 0;

      for (let i = 0; i < totalRows; i += CHUNK) {
        const chunk = allRows.slice(i, i + CHUNK);
        const chunkNum = Math.floor(i / CHUNK) + 1;
        const action = i === 0 ? "clear_log" : "log";

        updateStatus(
          `Syncing chunk ${chunkNum}/${totalChunks}… (${written}/${totalRows} sets)`,
          "syncing",
        );

        const data = await this._getFromSheets(action, chunk);

        if (!data.ok) {
          throw new Error(data.error || "Chunk " + chunkNum + " failed");
        }

        written += data.rows_written || 0;
      }

      updateStatus(`Done! ${written} sets synced.`, "success");
      this.showSuccessMessage(`Bulk sync complete: ${written} sets synced`);
    } catch (err) {
      console.error("Bulk sync error:", err);
      updateStatus("Sync failed: " + err.message, "error");
      this.showSuccessMessage("Bulk sync failed: " + err.message);
    } finally {
      this.sheetsIsSyncing = false;
    }
  }

  /** Render live status info inside the Sync tab */
  renderSyncTabStatus() {
    const urlInput = document.getElementById("sheetsUrlInput");
    const autoSyncToggle = document.getElementById("sheetsAutoSync");
    const statusEl = document.getElementById("syncStatus");

    if (urlInput) urlInput.value = this.googleSheetsUrl;
    if (autoSyncToggle) autoSyncToggle.checked = this.googleSheetsAutoSync;

    if (statusEl && !this.sheetsIsSyncing) {
      const setCount = this._sessionsToSetRows(this.sessions).length;
      statusEl.textContent = this.googleSheetsUrl
        ? `Ready · ${this.sessions.length} exercises, ${setCount} sets available to sync`
        : "Enter your Apps Script URL above to get started";
      statusEl.className = "sync-status";
    }
  }

  /** Wire up event listeners for the Sync tab elements */
  setupSyncTabListeners() {
    const urlInput = document.getElementById("sheetsUrlInput");
    if (urlInput) {
      urlInput.addEventListener("change", () => {
        this.saveGoogleSheetsUrl(urlInput.value);
        this.renderSyncTabStatus();
      });
    }

    const autoSyncToggle = document.getElementById("sheetsAutoSync");
    if (autoSyncToggle) {
      autoSyncToggle.addEventListener("change", () => {
        this.saveGoogleSheetsAutoSync(autoSyncToggle.checked);
      });
    }

    const testBtn = document.getElementById("sheetsTestBtn");
    if (testBtn) {
      testBtn.addEventListener("click", () => {
        this.testSheetsConnection();
      });
    }

    const bulkSyncBtn = document.getElementById("sheetsBulkSyncBtn");
    if (bulkSyncBtn) {
      bulkSyncBtn.addEventListener("click", () => {
        const setCount = this._sessionsToSetRows(this.sessions).length;
        if (
          confirm(
            `This will clear the Log sheet and re-sync ${setCount} sets from ${this.sessions.length} exercises. Continue?`,
          )
        ) {
          this.bulkSyncToSheets();
        }
      });
    }
  }

  showSuccessMessage(message) {
    const existingMessage = document.querySelector(".success-message");
    if (existingMessage) {
      existingMessage.remove();
    }

    const messageDiv = document.createElement("div");
    messageDiv.className = "success-message";
    messageDiv.setAttribute("role", "status");
    messageDiv.setAttribute("aria-live", "polite");
    messageDiv.textContent = message;

    document.body.appendChild(messageDiv);

    // Auto-dismiss.
    setTimeout(() => {
      messageDiv.classList.add("is-leaving");
      setTimeout(() => messageDiv.remove(), 260);
    }, 2600);
  }

  /**
   * Fire a short haptic pulse on devices that support it. Silent no-op on
   * desktops and browsers that ignore the API, so it's safe to call anywhere.
   * @param {number|number[]} pattern
   */
  haptic(pattern = 8) {
    if (typeof navigator === "undefined" || !navigator.vibrate) return;
    try {
      navigator.vibrate(pattern);
    } catch (_err) {
      /* devices without vibrator throw silently */
    }
  }
}

// ============================================
// Initialize Application
// ============================================

document.addEventListener("DOMContentLoaded", () => {
  const app = new WorkoutTracker();
});

// Add CSS for success message animations
const style = document.createElement("style");
style.textContent = `
    @keyframes slideIn {
        from {
            transform: translateX(100%);
            opacity: 0;
        }
        to {
            transform: translateX(0);
            opacity: 1;
        }
    }
    
    @keyframes slideOut {
        from {
            transform: translateX(0);
            opacity: 1;
        }
        to {
            transform: translateX(100%);
            opacity: 0;
        }
    }
`;
document.head.appendChild(style);

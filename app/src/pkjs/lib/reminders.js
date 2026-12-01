/**
 * Copyright 2025 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

var timeline = require('../actions/timeline');

// Store reminders in localStorage
var REMINDERS_STORAGE_KEY = 'billy_reminders';
// Keep expired reminders for 24 hours before cleanup
var EXPIRED_REMINDER_TTL = 24 * 60 * 60 * 1000; // 24 hours in milliseconds

function loadReminders() {
  try {
    var stored = localStorage.getItem(REMINDERS_STORAGE_KEY);
    var parsed = stored ? JSON.parse(stored) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

function saveReminders(reminders) {
  try {
    localStorage.setItem(REMINDERS_STORAGE_KEY, JSON.stringify(reminders));
  } catch (e) {
    // Best-effort persistence.
  }
}

function cleanupExpiredReminders() {
  var reminders = loadReminders();
  var now = new Date();
  var cutoffTime = now.getTime() - EXPIRED_REMINDER_TTL;
  
  // Filter out reminders that are older than the cutoff time
  var activeReminders = reminders.filter(function(reminder) {
    var reminderTime = new Date(reminder.time).getTime();
    return reminderTime > cutoffTime;
  });
  
  // If we removed any reminders, save the updated list
  if (activeReminders.length < reminders.length) {
    console.log("Cleaned up " + (reminders.length - activeReminders.length) + " expired reminders");
    saveReminders(activeReminders);
  }
  
  return activeReminders;
}

function addReminder(text, time, callback) {
  // Clean up expired reminders first
  cleanupExpiredReminders();

  var parsedDate = new Date(time);
  if (isNaN(parsedDate.getTime())) {
    var invalidErr = new Error('Invalid reminder time: ' + time);
    if (callback) {
      callback(invalidErr);
      return null;
    }
    throw invalidErr;
  }
  var date = parsedDate.toISOString();
  var reminderId = "billy-reminder-" + Math.random();

  var pin = {
    "id": reminderId,
    "time": date,
    "layout": {
      "type": "genericPin",
      "title": text,
      "tinyIcon": "system://images/NOTIFICATION_REMINDER"
    },
    "reminders": [{
      "time": date,
      "layout": {
        "type": "genericReminder",
        "title": text,
        "tinyIcon": "system://images/NOTIFICATION_REMINDER"
      }
    }]
  };

  function persistLocal() {
    var reminders = loadReminders();
    reminders.push({
      id: reminderId,
      time: date,
      what: text
    });
    saveReminders(reminders);
  }

  if (callback) {
    timeline.insertUserPin(pin, function(err) {
      if (err) {
        callback(err);
        return;
      }
      persistLocal();
      callback(null, reminderId);
    });
    return reminderId;
  }

  timeline.insertUserPin(pin);
  persistLocal();
  return reminderId;
}

function deleteReminder(id, callback) {
  // Clean up expired reminders first
  cleanupExpiredReminders();

  var reminders = loadReminders();
  var reminderIndex = -1;
  for (var i = 0; i < reminders.length; i++) {
    if (reminders[i].id === id) {
      reminderIndex = i;
      break;
    }
  }

  if (reminderIndex === -1) {
    if (callback) {
      callback(null, false);
    }
    return false;
  }

  function removeLocal() {
    var latest = loadReminders();
    for (var j = 0; j < latest.length; j++) {
      if (latest[j].id === id) {
        latest.splice(j, 1);
        saveReminders(latest);
        return true;
      }
    }
    return false;
  }

  if (callback) {
    timeline.deleteUserPin(id, function(err) {
      if (err) {
        callback(err, false);
        return;
      }
      removeLocal();
      callback(null, true);
    });
    return true;
  }

  timeline.deleteUserPin(id);
  reminders.splice(reminderIndex, 1);
  saveReminders(reminders);
  return true;
}

function getAllReminders() {
  // Clean up expired reminders before returning the list
  var reminders = cleanupExpiredReminders();
  
  // Sort reminders by time
  reminders.sort(function(a, b) {
    return new Date(a.time) - new Date(b.time);
  });
  
  // Only return future reminders
  var now = new Date();
  return reminders.filter(function(r) {
    return new Date(r.time) > now;
  });
}

module.exports = {
  addReminder: addReminder,
  deleteReminder: deleteReminder,
  getAllReminders: getAllReminders
}; 
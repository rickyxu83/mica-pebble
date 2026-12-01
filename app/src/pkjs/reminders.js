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

var reminders = require('./lib/reminders');
var diagnostics = require('./agent/diagnostics');
var messageQueue = require('./lib/message_queue').Queue;

function handleReminderMessage(data) {
  if (data.REMINDER_LIST_REQUEST) {
    var allReminders = reminders.getAllReminders();

    // Convert from storage format to menu format, skipping any invalid timestamps.
    var menuReminders = [];
    for (var i = 0; i < allReminders.length; i++) {
      var r = allReminders[i];
      var d = new Date(r.time);
      if (!isNaN(d.getTime())) {
        menuReminders.push({
          id: r.id,
          text: r.what,
          time: d
        });
      }
    }

    diagnostics.record('reminder_list', 'list request: sending count=' + menuReminders.length);

    // Enqueue count followed by each reminder through the shared queue so
    // REMINDER_COUNT always lands before items and never collides with other sends.
    messageQueue.enqueue({
      'REMINDER_COUNT': menuReminders.length
    });
    for (var j = 0; j < menuReminders.length; j++) {
      var reminder = menuReminders[j];
      messageQueue.enqueue({
        'REMINDER_TEXT': reminder.text,
        'REMINDER_ID': reminder.id,
        'REMINDER_TIME': Math.floor(reminder.time.getTime() / 1000)
      });
    }
    return true;
  } else if (data.REMINDER_DELETE) {
    var id = data.REMINDER_DELETE;
    diagnostics.record('reminder_delete', 'delete requested id=' + id);
    try {
      reminders.deleteReminder(id, function(err) {
        if (err) {
          console.error('Failed to delete reminder:', err);
          diagnostics.record('reminder_delete', 'delete failed id=' + id + ': ' + err.message);
        } else {
          diagnostics.record('reminder_delete', 'delete done id=' + id);
        }
      });
    } catch (err) {
      console.error('Failed to delete reminder:', err);
      diagnostics.record('reminder_delete', 'delete failed id=' + id + ': ' + err.message);
    }
    return true;
  }
  return false;
}

module.exports = {
  handleReminderMessage: handleReminderMessage
}; 

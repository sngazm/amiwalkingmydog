#include "log.h"

#include <stdarg.h>

constexpr size_t MAX_BYTES = 16 * 1024;

static SemaphoreHandle_t mutex;
static String buffer;
static uint32_t dropped = 0;

// あふれたら古い行から捨てる。
static void trim() {
  while (buffer.length() > MAX_BYTES) {
    int cut = buffer.indexOf('\n', buffer.length() - MAX_BYTES * 3 / 4);
    if (cut < 0) cut = buffer.length() - 1;
    for (int i = 0; i <= cut; i++) dropped += buffer[i] == '\n';
    buffer.remove(0, cut + 1);
  }
}

void logBegin() { mutex = xSemaphoreCreateMutex(); }

void logLine(const char* fmt, ...) {
  char text[200];
  va_list args;
  va_start(args, fmt);
  vsnprintf(text, sizeof(text), fmt, args);
  va_end(args);
  char line[220];
  snprintf(line, sizeof(line), "%lu\t%s\n", millis(), text);
  Serial.print(line);
  xSemaphoreTake(mutex, portMAX_DELAY);
  buffer += line;
  trim();
  xSemaphoreGive(mutex);
}

String logTake() {
  xSemaphoreTake(mutex, portMAX_DELAY);
  String out = buffer;
  buffer = "";
  if (dropped) {
    out += String(millis()) + "\tlog dropped=" + dropped + "\n";
    dropped = 0;
  }
  xSemaphoreGive(mutex);
  return out;
}

void logRestore(const String& lines) {
  xSemaphoreTake(mutex, portMAX_DELAY);
  buffer = lines + buffer;
  trim();
  xSemaphoreGive(mutex);
}

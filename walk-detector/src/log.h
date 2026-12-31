// ログをためておき、USBシリアルとサーバーの両方へ出す。
#pragma once
#include <Arduino.h>

void logBegin();
void logLine(const char* fmt, ...) __attribute__((format(printf, 1, 2)));
// たまっているログを取り出す。送信に失敗したら logRestore で戻す。
String logTake();
void logRestore(const String& lines);

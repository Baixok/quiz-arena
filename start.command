#!/bin/bash
# Start Quiz Arena (background service) and open the teacher page.
PLIST="$HOME/Library/LaunchAgents/com.quizarena.server.plist"
launchctl bootstrap gui/$(id -u) "$PLIST" 2>/dev/null
launchctl kickstart gui/$(id -u)/com.quizarena.server 2>/dev/null
sleep 2
open "http://localhost:8000/host"
echo "Quiz Arena is running. เกมเปิดแล้ว — ปิดหน้าต่างนี้ได้เลย"

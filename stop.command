#!/bin/bash
# Stop Quiz Arena until the next login (or until start.command is opened).
launchctl bootout gui/$(id -u)/com.quizarena.server 2>/dev/null
echo "Quiz Arena stopped. ปิดเกมแล้ว (จะเปิดเองอีกครั้งเมื่อเปิดเครื่องครั้งถัดไป)"

#!/bin/bash
# Stop the Classroom automation driver (closes the automation Firefox too).
pkill -f "classroom-bot/driver.js" 2>/dev/null && echo "STOPPED" || echo "NOT RUNNING"

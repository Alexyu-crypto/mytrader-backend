@echo off
title ROYAL MASTER FOREX - Binance Queue Worker
cd /d "%~dp0"
chcp 65001 >nul
python binance_queue_worker.py
echo.
echo Worker stopped. Press any key to close.
pause >nul

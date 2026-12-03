Write-Host "Starting 1XPay Local Servers..." -ForegroundColor Cyan

# Start Backend
Start-Process cmd -ArgumentList "/k", "cd /d C:\Users\beher\Desktop\Project\1xpay\backend && npm.cmd start" -WindowStyle Normal

# Start Frontend
Start-Process cmd -ArgumentList "/k", "cd /d C:\Users\beher\Desktop\Project\1xpay\frontend && npm.cmd run dev" -WindowStyle Normal

# Start Admin Panel
Start-Process cmd -ArgumentList "/k", "cd /d C:\Users\beher\Desktop\Project\1xpay\admin-panel && npm.cmd run dev" -WindowStyle Normal

Write-Host "All servers starting up! Check the separate console windows." -ForegroundColor Green

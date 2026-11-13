# Sets hand-chosen signing on the app itself (never on the libraries) in the project Expo has just made.
# Run from app/ on the build Mac, after `expo prebuild` and `pod install`. Needs TEAM_ID, PROFILE_NAME,
# SIGN_IDENTITY and BUILD_NUMBER in the environment.
require 'xcodeproj'

path = Dir['ios/*.xcodeproj'].first or abort 'no Xcode project in ios/'
project = Xcodeproj::Project.open(path)
apps = project.targets.select { |t| t.respond_to?(:product_type) && t.product_type == 'com.apple.product-type.application' }
abort "expected one app in #{path}, found #{apps.size}" unless apps.size == 1

%w[TEAM_ID PROFILE_NAME SIGN_IDENTITY BUILD_NUMBER].each { |k| abort "#{k} is not set" if ENV[k].to_s.empty? }

apps.first.build_configurations.each do |config|
  s = config.build_settings
  s['CODE_SIGN_STYLE'] = 'Manual'
  s['DEVELOPMENT_TEAM'] = ENV['TEAM_ID']
  s['PROVISIONING_PROFILE_SPECIFIER'] = ENV['PROFILE_NAME']
  s['CODE_SIGN_IDENTITY'] = ENV['SIGN_IDENTITY']
  s['CODE_SIGN_IDENTITY[sdk=iphoneos*]'] = ENV['SIGN_IDENTITY']
  s['CURRENT_PROJECT_VERSION'] = ENV['BUILD_NUMBER']
end
project.save
puts "signing set on #{apps.first.name} (build #{ENV['BUILD_NUMBER']})"
